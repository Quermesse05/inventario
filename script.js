(function () {
    var IDLE_MS = 2 * 24 * 60 * 60 * 1000; // sessão expira após 2 dias sem atividade
    var POLL_MS = 30 * 1000;
    var PAGE_SIZE = 1000;
    var MSG_MS = 5000; // tempo que um aviso de sucesso fica no ecrã
    var ACTIVITY_KEY = "inventario:ultima-atividade";
    var MESSAGE_KEY = "inventario:mensagem";
    var MSG_EXPIRED = "A sessão expirou por inatividade. Entre novamente.";
    var MSG_NO_PROFILE = "Não foi possível carregar o seu perfil. Fale com o administrador.";
    var MSG_STALE = "Não foi possível atualizar. A mostrar os últimos dados obtidos.";

    // Entrada por link de email: ler o token antes de o Supabase o retirar do URL.
    // Só conta como entrada se a sessão obtida for mesmo a deste link (ver settleLink).
    var linkToken = new URLSearchParams(location.hash.slice(1)).get("access_token") ||
        new URLSearchParams(location.search).get("access_token");
    var undoLink = linkToken ? startCount() : null;

    var sb = window.supabase.createClient(
        "https://hhjqkdyskvsbpdrwlzwy.supabase.co",
        "sb_publishable_osHd6xlbD4wCTqLnI1AgZQ_h9nqQKpM",
        // As repetições ficam a cargo da consulta automática
        { db: { retry: false }, global: { fetch: fetchSignedIn } }
    );
    var MAX_RANGE = 1000;
    var SITE_URL = "https://madalena13.github.io/inventario/";
    var me = null, role = null, allItems = [];
    var itemsLoaded = false, lastSearch = null, results = null, currentTab = "search";
    var armed = {};        // itens à espera da confirmação de apagar
    var pendingRoles = {}; // papéis escolhidos mas ainda por guardar
    var imp = null, importSeq = 0; // importação do Excel em curso
    var drawn = {};        // linhas já desenhadas em cada lista
    var seq = { search: 0, manage: 0, users: 0, role: 0 }; // para ignorar respostas antigas

    // Se o token não puder ser renovado, a biblioteca envia o pedido como anónimo e o RLS
    // devolve listas vazias, como se tudo tivesse sido apagado. Tratar isso como falha.
    function fetchSignedIn(url, opts) {
        var auth = new Headers(opts && opts.headers).get("Authorization") || "";
        if (String(url).indexOf("/rest/v1/") >= 0 && (!auth || auth.indexOf("Bearer sb_publishable_") === 0)) {
            return Promise.reject(new Error("sessão indisponível"));
        }
        return fetch(url, opts);
    }
    function $(id) { return document.getElementById(id); }
    function norm(s) { return String(s == null ? "" : s).trim().toLowerCase(); }
    function el(tag, cls, text) {
        var n = document.createElement(tag);
        if (cls) n.className = cls;
        if (text != null) n.textContent = text;
        return n;
    }
    // Os avisos de sucesso desaparecem sozinhos. Ficam os erros, os que indicam uma operação
    // em curso (acabam em "...") e os do ecrã de entrada, que dão instruções a seguir.
    var msgTimers = {};
    function say(id, text, isErr) {
        var m = $(id);
        var busy = !isErr && /\.\.\.$/.test(text || "");
        var info = !isErr && !busy && id === "auth-msg";
        clearTimeout(msgTimers[id]);
        m.textContent = text || "";
        m.className = "msg" + (isErr ? " error" : busy ? " busy" : info ? " info" : "");
        if (text && !isErr && !busy && !info) msgTimers[id] = setTimeout(function () { say(id, ""); }, MSG_MS);
    }
    function canManage() { return role === "admin" || role === "gestor"; }
    function roleLabel(r) { return r === "admin" ? "Administrador" : r === "gestor" ? "Gestor" : "Utilizador"; }
    function traduzir(m) {
        var map = {
            "Invalid login credentials": "Email ou palavra-passe incorretos.",
            "User already registered": "Já existe uma conta com esse email.",
            "Email not confirmed": "Confirme o email antes de entrar (veja a sua caixa de correio).",
            "Password should be at least 6 characters.": "A palavra-passe deve ter pelo menos 6 caracteres."
        };
        return map[m] || m;
    }
    function sortNums(a, b) { return String(a.number).localeCompare(String(b.number), "pt", { numeric: true }); }

    // Para a imagem do avatar
    function initials(s) {
        var parts = String(s).trim().split(/[\s@.]+/).filter(Boolean);
        if (!parts.length) return "?";
        return (parts[0][0] + (parts.length > 1 ? parts[1][0] : "")).toUpperCase();
    }

    // ---------- Inatividade ----------
    function lsGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
    function lsSet(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* sem armazenamento */ } }
    function lsDel(k) { try { localStorage.removeItem(k); } catch (e) { /* sem armazenamento */ } }

    // Sem hora registada (ou com uma hora inválida) a sessão conta como expirada
    function isIdle() {
        var t = parseInt(lsGet(ACTIVITY_KEY), 10);
        return isNaN(t) || Math.abs(Date.now() - t) >= IDLE_MS;
    }
    // Inicia a contagem antes de entrar, para os outros separadores já a encontrarem
    // quando receberem a sessão. Devolve uma função que a repõe se a entrada falhar.
    function startCount() {
        var before = lsGet(ACTIVITY_KEY), mine = String(Date.now());
        lsSet(ACTIVITY_KEY, mine);
        return function () {
            if (lsGet(ACTIVITY_KEY) !== mine) return;
            if (before === null) lsDel(ACTIVITY_KEY); else lsSet(ACTIVITY_KEY, before);
        };
    }
    function settleLink(session) {
        if (!undoLink) return;
        if (!session || session.access_token !== linkToken) undoLink();
        undoLink = null;
    }
    function isActive() { return !!(me || recovering || pendingSession || loadingId); }
    function expireIfIdle() {
        if (!isActive() || !isIdle()) return false;
        endSession(MSG_EXPIRED);
        return true;
    }
    function onActivity(e) {
        if (!isActive()) return;
        if (expireIfIdle()) {
            // O gesto que descobre o fim do prazo não pode executar a ação
            if (e.cancelable) e.preventDefault();
            e.stopImmediatePropagation();
            return;
        }
        if (Date.now() - parseInt(lsGet(ACTIVITY_KEY), 10) >= 1000) lsSet(ACTIVITY_KEY, String(Date.now()));
    }
    // "wheel" e "touchmove" em vez de "scroll", que também dispara quando a lista é redesenhada
    ["pointerdown", "click", "keydown"].forEach(function (t) { window.addEventListener(t, onActivity, true); });
    ["touchstart", "touchmove", "wheel"].forEach(function (t) {
        window.addEventListener(t, onActivity, { capture: true, passive: true });
    });

    // ---------- Comunicação entre separadores ----------
    var channel = window.BroadcastChannel ? new BroadcastChannel("inventario") : null;
    function notify(msg) {
        if (channel) channel.postMessage(msg);
        else lsSet(MESSAGE_KEY, JSON.stringify({ msg: msg, at: Date.now() + Math.random() }));
    }
    function onMessage(msg) {
        if (msg.type === "data" && !document.hidden) refresh(true);
        // Se já houver nova contagem, entretanto alguém voltou a entrar
        if (msg.type === "signed-out" && lsGet(ACTIVITY_KEY) === null) leave(msg.text);
    }
    if (channel) channel.onmessage = function (e) { onMessage(e.data); };
    window.addEventListener("storage", function (e) {
        if (e.key === null || (e.key === ACTIVITY_KEY && e.newValue === null)) { if (isActive()) leave(); }
        else if (e.key === MESSAGE_KEY && e.newValue) onMessage(JSON.parse(e.newValue).msg);
    });

    // ---------- Ecrã de entrada ----------
    function setAuthTab(name) {
        var isLogin = name === "login";
        $("form-login").hidden = !isLogin;
        $("form-signup").hidden = isLogin;
        $("auth-tab-login").classList.toggle("active", isLogin);
        $("auth-tab-signup").classList.toggle("active", !isLogin);
        say("auth-msg", "");
    }
    $("auth-tab-login").onclick = function () { setAuthTab("login"); };
    $("auth-tab-signup").onclick = function () { setAuthTab("signup"); };

    $("form-login").addEventListener("submit", async function (e) {
        e.preventDefault();
        say("auth-msg", "A entrar...");
        if (signingOut) await signingOut;
        var undo = startCount();
        var r = await sb.auth.signInWithPassword({ email: $("l-email").value.trim(), password: $("l-pass").value });
        if (r.error) { undo(); say("auth-msg", traduzir(r.error.message), true); }
    });

    $("form-signup").addEventListener("submit", async function (e) {
        e.preventDefault();
        say("auth-msg", "A criar conta...");
        if (signingOut) await signingOut;
        var undo = startCount();
        var r = await sb.auth.signUp({ email: $("s-email").value.trim(), password: $("s-pass").value, options: { emailRedirectTo: SITE_URL, data: { name: $("s-name").value.trim() } } });
        if (r.error || !r.data.session) undo();
        if (r.error) { say("auth-msg", traduzir(r.error.message), true); return; }
        if (!r.data.session) say("auth-msg", "Conta criada. Confirme o email e depois faça login.");
    });

    document.querySelectorAll(".eye").forEach(function (b) {
        b.onclick = function () {
            var inp = $(b.getAttribute("data-target"));
            var mostrar = inp.type === "password";
            inp.type = mostrar ? "text" : "password";
            b.textContent = mostrar ? "Ocultar" : "Mostrar";
        };
    });

    $("logout").onclick = function () { endSession(); };

    // Em desktop os detalhes estão sempre visíveis, por isso aria-expanded só existe em mobile
    var mobile = window.matchMedia("(max-width: 560px)");
    function setMenu(open) {
        $("user-bar").classList.toggle("open", open);
        if (mobile.matches) $("who-avatar").setAttribute("aria-expanded", String(open));
        else $("who-avatar").removeAttribute("aria-expanded");
    }
    function closeMenu() { setMenu(false); }
    closeMenu();
    if (mobile.addEventListener) mobile.addEventListener("change", closeMenu);
    else mobile.addListener(closeMenu);
    $("who-avatar").onclick = function () { setMenu(!$("user-bar").classList.contains("open")); };
    // O iPhone não envia "click" ao tocar em zonas não interativas; "pointerdown" sim
    ["pointerdown", "click"].forEach(function (t) {
        document.addEventListener(t, function (e) {
            if (!$("user-bar").contains(e.target)) closeMenu();
        });
    });
    document.addEventListener("keydown", function (e) { if (e.key === "Escape") closeMenu(); });

    function showAuth() {
        $("auth-view").hidden = false;
        $("app").hidden = true;
        $("user-bar").hidden = true;
    }
    function showApp() {
        $("auth-view").hidden = true;
        $("app").hidden = false;
        $("user-bar").hidden = false;
        say("auth-msg", "");
    }

    // ---------- Sessão ----------
    var recovering = false;
    var pendingSession = null; // sessão válida cujo perfil ainda não foi possível carregar
    var loadingId = null;      // utilizador cujo perfil está a ser carregado
    var signingOut = null;
    var authSeq = 0;

    function clearData() {
        Object.keys(seq).forEach(function (k) { seq[k]++; });
        allItems = []; itemsLoaded = false; lastSearch = null; results = null;
        armed = {}; pendingRoles = {};
        draw($("s-result"), "search", []);
        draw($("l-items"), "manage", []);
        draw($("u-list"), "users", []);
        $("s-number").value = "";
        $("l-filter").value = "";
        $("l-estado").value = "todos";
        $("form-add").reset();
        resetImport();
        ["app-msg", "add-msg", "users-msg"].forEach(function (id) { say(id, ""); });
        ["who-avatar", "who-name", "who-email", "who-role"].forEach(function (id) { $(id).textContent = ""; });
        closeMenu();
    }

    // Volta ao login neste separador
    function leave(text) {
        if (isActive()) {
            authSeq++;
            me = null; role = null; pendingSession = null; loadingId = null; recovering = false;
            clearData();
            $("form-newpass").hidden = true;
            $("auth-tab-login").parentNode.hidden = false;
            ["l-pass", "s-pass", "n-pass"].forEach(function (id) { $(id).value = ""; });
            setAuthTab("login");
        }
        showAuth();
        if (text) say("auth-msg", text, true);
    }

    // Termina a sessão em todos os separadores, mesmo sem rede
    function endSession(text) {
        leave(text);
        lsDel(ACTIVITY_KEY);
        notify({ type: "signed-out", text: text });
        if (signingOut) return;
        var p = signOutLocal();
        signingOut = p;
        p.then(function () { signingOut = null; });
    }
    async function signOutLocal() {
        var done = sb.auth.signOut({ scope: "local" }).catch(function () { });
        await Promise.race([done, new Promise(function (ok) { setTimeout(ok, 4000); })]);
        // Sem rede, a biblioteca pode demorar ou falhar: garantir que a sessão não fica guardada
        if (lsGet(ACTIVITY_KEY) === null && sb.auth.storageKey) lsDel(sb.auth.storageKey);
    }

    // Confirmar a sessão antes de consultar, para distinguir "terminou" de "sem rede"
    async function authError() {
        var s = await sb.auth.getSession();
        if (s.error) return s.error;
        return s.data.session ? null : { message: "sessão terminada", signedOut: true };
    }
    async function fetchProfile(id) {
        var err = await authError();
        if (err) return { error: err };
        return sb.from("profiles").select("role,name").eq("id", id).maybeSingle();
    }

    function showProfile(p) {
        role = p.role;
        var nome = p.name || me.email;
        $("who-avatar").textContent = initials(nome);
        $("who-avatar").className = "avatar role-" + role;
        $("who-name").textContent = nome;
        $("who-email").textContent = p.name ? me.email : "";
        $("who-role").textContent = roleLabel(role);
        $("who-role").className = "role-pill role-" + role;
        $("tab-manage").hidden = !canManage();
        $("tab-users").hidden = role !== "admin";
    }

    async function handleSession(session) {
        if (!session) { leave(); return; }
        if (signingOut && isIdle()) return; // evento atrasado de uma sessão que está a terminar
        if (isIdle()) { endSession(MSG_EXPIRED); return; }
        var user = session.user;
        // Renovação do token ou regresso à página: manter o separador e os dados
        if (me && me.id === user.id) { me = user; return; }
        if (loadingId === user.id) return;
        if (me) leave(); // entrou outra conta noutro separador
        var n = ++authSeq;
        loadingId = user.id;
        var r = await fetchProfile(user.id);
        if (n !== authSeq) return;
        if (expireIfIdle()) return;
        loadingId = null;
        if (r.error) {
            pendingSession = session;
            showAuth();
            say("auth-msg", "Não foi possível carregar o seu perfil. A tentar novamente dentro de momentos.", true);
            return;
        }
        if (!r.data) { endSession(MSG_NO_PROFILE); return; }
        pendingSession = null;
        me = user;
        showProfile(r.data);
        showApp();
        setTab("search");
    }

    // ---------- Atualização automática ----------
    async function refreshRole() {
        var t = ++seq.role;
        var r = await fetchProfile(me.id);
        if (t !== seq.role) return;
        if (r.error) return r.error;
        if (!r.data) { endSession(MSG_NO_PROFILE); return; }
        var before = role;
        showProfile(r.data);
        if (role === before) return;
        if (!canManage()) { seq.manage++; allItems = []; itemsLoaded = false; armed = {}; draw($("l-items"), "manage", []); resetImport(); }
        if (role !== "admin") { seq.users++; pendingRoles = {}; draw($("u-list"), "users", []); }
        if ($("tab-" + currentTab).hidden) setTab("search");
        else if (currentTab === "search") renderSearch();
        say("app-msg", "O seu papel mudou para " + roleLabel(role) + ".");
    }

    var refreshAt = 0, refreshSeq = 0;
    async function refresh(force) {
        if (!me) return;
        // Não acumular consultas em redes lentas (mas não ficar preso a um pedido sem resposta)
        if (!force && refreshAt && Date.now() - refreshAt < 2 * POLL_MS) return;
        var n = ++refreshSeq;
        refreshAt = Date.now();
        var err = await refreshRole();
        if (!err && me && n === refreshSeq) err = await LOADERS[currentTab]();
        if (n !== refreshSeq) return;
        refreshAt = 0;
        if (!me) return;
        if (err && err.signedOut) endSession();
        else if (err) say("app-msg", MSG_STALE, true);
        else if ($("app-msg").textContent === MSG_STALE) say("app-msg", "");
    }
    function check(force) {
        if (expireIfIdle() || document.hidden) return;
        if (pendingSession) handleSession(pendingSession);
        else refresh(force);
    }
    setInterval(function () { check(false); }, POLL_MS);
    document.addEventListener("visibilitychange", function () { check(true); });
    window.addEventListener("pageshow", function (e) { if (e.persisted) check(true); });
    window.addEventListener("focus", expireIfIdle);
    window.addEventListener("online", function () { check(true); });

    // Desenha uma lista mexendo só nas linhas que mudaram, para não perder foco nem cliques a meio
    function draw(box, name, entries) {
        var old = drawn[name] || {}, now = {};
        var nodes = entries.map(function (e) {
            var o = old["k" + e.key];
            if (!o || o.sig !== e.sig) o = { sig: e.sig, node: e.build() };
            now["k" + e.key] = o;
            return o.node;
        });
        drawn[name] = now;
        var keep = new Set(nodes);
        Array.from(box.childNodes).forEach(function (n) { if (!keep.has(n)) box.removeChild(n); });
        var cur = box.firstChild;
        nodes.forEach(function (n) {
            if (n === cur) cur = cur.nextSibling;
            else box.insertBefore(n, cur);
        });
    }
    function textEntry(key, text) {
        return { key: key, sig: text, build: function () { return el("p", "empty", text); } };
    }

    // Deferido para evitar chamadas ao Supabase dentro do callback de auth
    function showNewPass() {
        if (isIdle()) { endSession(MSG_EXPIRED); return; }
        authSeq++;
        me = null; role = null; pendingSession = null; loadingId = null;
        clearData();
        $("auth-view").hidden = false;
        $("app").hidden = true;
        $("user-bar").hidden = true;
        $("auth-tab-login").parentNode.hidden = true;
        $("form-login").hidden = true;
        $("form-signup").hidden = true;
        $("form-newpass").hidden = false;
        say("auth-msg", "Escolha uma palavra-passe nova para a sua conta.");
    }

    $("forgot").onclick = async function () {
        var email = $("l-email").value.trim();
        if (!email) { say("auth-msg", "Escreva primeiro o seu email no campo de cima.", true); return; }
        say("auth-msg", "A enviar email...");
        var r = await sb.auth.resetPasswordForEmail(email, { redirectTo: SITE_URL });
        if (r.error) say("auth-msg", traduzir(r.error.message), true);
        else say("auth-msg", "Se o email estiver registado, vai receber um link para repor a palavra-passe.");
    };

    $("form-newpass").addEventListener("submit", async function (e) {
        e.preventDefault();
        var r = await sb.auth.updateUser({ password: $("n-pass").value });
        if (r.error) { say("auth-msg", traduzir(r.error.message), true); return; }
        recovering = false;
        $("n-pass").value = "";
        $("form-newpass").hidden = true;
        $("form-login").hidden = false;
        $("auth-tab-login").parentNode.hidden = false;
        var s = await sb.auth.getSession();
        handleSession(s.data.session);
        say("auth-msg", "Palavra-passe alterada com sucesso.");
    });

    sb.auth.onAuthStateChange(function (event, session) {
        settleLink(session);
        if (event === "PASSWORD_RECOVERY") {
            recovering = true;
            setTimeout(showNewPass, 0);
            return;
        }
        setTimeout(function () { if (!recovering) handleSession(session); }, 0);
    });

    // ---------- Separadores ----------
    var VIEWS = ["search", "manage", "users"];
    function setTab(name) {
        if (name !== currentTab) { armed = {}; draw($("l-items"), "manage", []); }
        currentTab = name;
        VIEWS.forEach(function (k) {
            $("view-" + k).hidden = k !== name;
            $("tab-" + k).classList.toggle("active", k === name);
        });
        say("app-msg", "");
        openView(name);
    }
    async function openView(name) {
        var err = await LOADERS[name]();
        if (!err) return;
        if (name === "users") say("users-msg", "Erro: " + err.message, true);
        else say("app-msg", (name === "manage" ? "Erro ao carregar itens: " : "Erro na procura: ") + err.message, true);
    }
    $("tab-search").onclick = function () { setTab("search"); };
    $("tab-manage").onclick = function () { setTab("manage"); };
    $("tab-users").onclick = function () { setTab("users"); };

    // ---------- Botão de apagar (reutilizado) ----------
    function deleteButton(it, after) {
        var b = el("button", "ghost danger");
        b.type = "button";
        function label() {
            b.textContent = armed[it.id] ? "Confirmar: apagar " + it.name + " (nº " + it.number + ")" : "Apagar este item";
        }
        label();
        b.onclick = async function () {
            if (!armed[it.id]) {
                armed[it.id] = true;
                label();
                return;
            }
            b.disabled = true;
            var r = await sb.from("items").delete().eq("id", it.id).select("id");
            if (r.error) {
                say("app-msg", "Não foi possível apagar: " + r.error.message, true);
                b.disabled = false;
                return;
            }
            delete armed[it.id];
            if (!r.data || !r.data.length) {
                say("app-msg", "Nada foi apagado: o item já não existe ou não tem permissão.", true);
            } else {
                say("app-msg", "Item apagado: " + it.name + " (nº " + it.number + ").");
                notify({ type: "data" });
            }
            await after();
            b.disabled = false;
            label();
        };
        return b;
    }

    // ---------- Riscar como vendido (não apaga) ----------
    function soldButton(it, after) {
        var b = el("button", it.sold ? "ghost" : "primary", it.sold ? "Desfazer" : "Riscar (já saiu)");
        b.type = "button";
        b.style.marginTop = "12px";
        b.onclick = async function () {
            b.disabled = true;
            var upd = it.sold ? { sold: false, sold_at: null } : { sold: true, sold_at: new Date().toISOString() };
            var r = await sb.from("items").update(upd).eq("id", it.id).select();
            if (r.error || !r.data || !r.data.length) {
                say("app-msg", "Não foi possível atualizar: " + (r.error ? r.error.message : "sem permissão"), true);
                b.disabled = false;
                return;
            }
            say("app-msg", (it.sold ? "Desfeito: " : "Já saiu: ") + it.name + " (nº " + it.number + ").");
            notify({ type: "data" });
            await after();
            b.disabled = false;
        };
        return b;
    }

    // ---------- Procurar ----------
    async function doSearch() {
        var raw = $("s-number").value.trim();
        if (raw !== lastSearch) { results = null; draw($("s-result"), "search", []); }
        lastSearch = raw || null;
        if (!raw) {
            seq.search++;
            draw($("s-result"), "search", [textEntry("_vazio", "Escreva um número para procurar.")]);
            return;
        }
        var err = await loadSearch();
        if (err) say("app-msg", "Erro na procura: " + err.message, true);
    }
    // Repete a última procura feita, e não o texto que está a ser escrito.
    // Os carregamentos devolvem o erro, se houver, e mantêm os dados que já estavam no ecrã.
    async function loadSearch() {
        if (lastSearch === null) return;
        var t = ++seq.search;
        var err = await authError();
        var r = err ? { error: err } : await sb.from("items").select("*").eq("number", lastSearch).order("id");
        if (t !== seq.search) return;
        if (r.error) return r.error;
        results = r.data;
        renderSearch();
    }
    function renderSearch() {
        if (!results) return;
        draw($("s-result"), "search", results.length ? results.map(function (it) {
            return { key: it.id, sig: JSON.stringify([it, canManage()]), build: function () { return resultCard(it); } };
        }) : [textEntry("_vazio", "Nenhum item com o número " + lastSearch + ".")]);
    }
    function resultCard(it) {
        var card = el("div", "result");
        var title = el("div", "result-title");
        title.appendChild(el("h2", it.sold ? "sold" : null, it.name));

        if (it.sold) {
            title.appendChild(el("span", "badge", "JÁ SAIU"));
        }

        card.appendChild(title);
        var meta = el("div", "meta");
        var a = el("span"); a.appendChild(document.createTextNode("Número: ")); a.appendChild(el("strong", null, it.number));
        var b = el("span"); b.appendChild(document.createTextNode("Prateleira: ")); b.appendChild(el("strong", null, it.shelf));
        meta.appendChild(a); meta.appendChild(b);
        card.appendChild(meta);
        card.appendChild(el("div", "desc", it.description || ""));
        if (canManage()) card.appendChild(soldButton(it, loadSearch));
        return card;
    }
    $("s-btn").onclick = doSearch;
    $("s-number").addEventListener("keydown", function (e) { if (e.key === "Enter") doSearch(); });

    // ---------- Gerir: lista ----------
    // Página a página a partir do último id: funciona com qualquer "Max rows" e não salta
    // linhas se alguém apagar itens a meio
    async function fetchAllItems(isCurrent, cols) {
        var all = [];
        while (isCurrent()) {
            var q = sb.from("items").select(cols || "id,number,name,shelf,sold,sold_at", { count: "exact" }).order("id").limit(PAGE_SIZE);
            if (all.length) q = q.gt("id", all[all.length - 1].id);
            var r = await q;
            if (r.error) return r;
            all = all.concat(r.data);
            // count = linhas que faltavam ler, incluindo as desta página
            if (!r.data.length || (r.count !== null && r.data.length >= r.count)) break;
        }
        return { data: all };
    }
    async function loadItems() {
        var t = ++seq.manage;
        var err = await authError();
        var r = err ? { error: err } : await fetchAllItems(function () { return t === seq.manage; });
        if (t !== seq.manage) return;
        if (r.error) return r.error;
        allItems = r.data.sort(sortNums);
        itemsLoaded = true;
        var ids = {};
        allItems.forEach(function (i) { ids[i.id] = true; });
        Object.keys(armed).forEach(function (id) { if (!ids[id]) delete armed[id]; });
        renderList();
    }
    function renderList() {
        if (!itemsLoaded) return;
        var f = norm($("l-filter").value);
        var hojeStr = new Date().toDateString();
        var vendidosHoje = allItems.filter(function (i) { return i.sold && i.sold_at && new Date(i.sold_at).toDateString() === hojeStr; }).length;
        var totalVendidos = allItems.filter(function (i) { return i.sold; }).length;
        var entries = [textEntry("_resumo", "Já saíram hoje: " + vendidosHoje + " · Já saíram no total: " + totalVendidos + " · Itens no inventário: " + allItems.length)];
        var estado = $("l-estado").value;
        var list = allItems.filter(function (i) {
            if (estado === "vendidos" && !i.sold) return false;
            if (estado === "por-vender" && i.sold) return false;
            if (estado === "hoje" && !(i.sold && i.sold_at && new Date(i.sold_at).toDateString() === new Date().toDateString())) return false;
            return !f || norm(i.name).indexOf(f) >= 0 || norm(i.number).indexOf(f) >= 0 || norm(i.shelf).indexOf(f) >= 0;
        });
        if (!list.length) entries.push(textEntry("_vazio", allItems.length ? "Nada corresponde ao filtro." : "Ainda não há itens."));
        list.forEach(function (it) {
            entries.push({ key: it.id, sig: JSON.stringify(it), build: function () { return itemRow(it); } });
        });
        draw($("l-items"), "manage", entries);
    }
    function itemRow(it) {
        var row = el("div", "item");
        var info = el("div", "info");
        info.appendChild(el("strong", it.sold ? "sold" : null, it.name + (it.sold ? "  · JÁ SAIU" : "")));
        info.appendChild(el("span", null, "Nº " + it.number + " · Prateleira " + it.shelf));
        row.appendChild(info);
        row.appendChild(soldButton(it, loadItems));
        row.appendChild(deleteButton(it, loadItems));
        return row;
    }
    $("l-filter").addEventListener("input", renderList);
    $("l-estado").addEventListener("change", renderList);

    // ---------- Gerir: adicionar (um item ou intervalo) ----------
    $("form-add").addEventListener("submit", async function (e) {
        e.preventDefault();
        if (!canManage()) return;
        var name = $("f-name").value.trim();
        var number = $("f-number").value.trim();
        var endRaw = $("f-end").value.trim();
        var shelf = $("f-shelf").value.trim();
        var desc = $("f-desc").value.trim();
        if (!name || !number || !shelf) { say("add-msg", "Preencha nome, número e prateleira.", true); return; }

        var nums = [];
        if (endRaw) {
            if (!/^\d+$/.test(number) || !/^\d+$/.test(endRaw)) {
                say("add-msg", "Para um intervalo, os números têm de ser só algarismos.", true); return;
            }
            var s = parseInt(number, 10), t = parseInt(endRaw, 10);
            if (t < s) { say("add-msg", "O número final tem de ser maior ou igual ao inicial.", true); return; }
            if (t - s >= MAX_RANGE) { say("add-msg", "Intervalo demasiado grande (máximo 1000 itens de cada vez).", true); return; }
            for (var n = s; n <= t; n++) nums.push(String(n));
        } else {
            nums.push(number);
        }

        say("add-msg", "A verificar números...");
        var ex = await sb.from("items").select("number").in("number", nums);
        if (ex.error) { say("add-msg", "Erro: " + ex.error.message, true); return; }
        if (ex.data.length) {
            var taken = ex.data.map(function (x) { return x.number; });
            say("add-msg", "Já existem itens com os números: " + taken.slice(0, 10).join(", ") + (taken.length > 10 ? " ..." : "") + ". Nada foi guardado.", true);
            return;
        }

        if (!me) return; // a sessão terminou entretanto
        var rows = nums.map(function (x) {
            return { name: name, number: x, shelf: shelf, description: desc, created_by: me.id };
        });
        var ins = await sb.from("items").insert(rows);
        if (ins.error) { say("add-msg", "Não foi possível guardar: " + ins.error.message, true); return; }

        say("add-msg", nums.length === 1
            ? "Item guardado: " + name + " (nº " + number + ", " + shelf + ")."
            : nums.length + " itens guardados: " + name + " (nº " + number + " a " + endRaw + ", " + shelf + ").");
        $("form-add").reset();
        $("f-name").focus();
        notify({ type: "data" });
        loadItems();
    });

    // ---------- Gerir: importar do Excel ----------
    // Biblioteca carregada só ao escolher um ficheiro. "integrity" impede que corra uma versão adulterada.
    var XLSX_SRC = "https://cdn.jsdelivr.net/npm/read-excel-file@9.3.32/bundle/read-excel-file.min.js";
    var XLSX_HASH = "sha384-GmSnioUHKlhBBGNHvC8fLZRgn/7RkHezxajtackuxzWioX1Tz0tKG1pcSwFA6UKR";
    var IMPORT_MAX_BYTES = 5 * 1024 * 1024, IMPORT_MAX_ROWS = 5000, IMPORT_BATCH = 500;
    var IMPORT_COLS = "id,number,name,shelf,description,sold,created_by";
    var IMPORT_HEADERS = {
        numero: "number", n: "number", num: "number", "numero do item": "number",
        nome: "name", "nome do item": "name",
        prateleira: "shelf",
        descricao: "description"
    };
    var IMPORT_LABELS = { number: "Número", name: "Nome", shelf: "Prateleira", description: "Descrição" };
    var xlsxLoading = null;

    function loadXlsxLib() {
        if (window.readXlsxFile) return Promise.resolve();
        if (!xlsxLoading) xlsxLoading = new Promise(function (ok, fail) {
            var s = document.createElement("script");
            s.src = XLSX_SRC;
            s.integrity = XLSX_HASH;
            s.crossOrigin = "anonymous";
            s.onload = ok;
            s.onerror = function () {
                s.remove();
                xlsxLoading = null; // para se poder tentar de novo
                fail(new Error("Não foi possível carregar o leitor de Excel. Verifique a ligação e tente novamente."));
            };
            document.head.appendChild(s);
        });
        return xlsxLoading;
    }

    function resetImport() {
        imp = null;
        importSeq++;
        $("imp-btn").disabled = false;
        $("imp-panel").textContent = "";
        $("imp-panel").hidden = true;
        say("imp-msg", "");
    }

    $("imp-btn").onclick = function () { $("imp-file").click(); };
    $("imp-file").onchange = async function () {
        var file = this.files[0];
        this.value = ""; // permite escolher outra vez o mesmo ficheiro
        if (!file || !canManage() || (imp && imp.saving)) return;
        resetImport();
        var n = importSeq;
        $("imp-btn").disabled = true;
        say("imp-msg", "A ler o ficheiro...");
        try {
            var job = await prepareImport(file, function () { return n === importSeq && canManage(); });
            if (n !== importSeq || !job) return;
            say("imp-msg", "");
            $("imp-btn").disabled = false;
            imp = job;
            renderPreview();
        } catch (e) {
            if (n !== importSeq) return;
            $("imp-btn").disabled = false;
            say("imp-msg", importError(e), true);
        }
    };
    function importError(e) {
        if (e.code === "NO_DATA") return "O ficheiro está vazio.";
        if (e.code || e.name === "InvalidSpreadsheetError") return "O ficheiro não é um .xlsx válido. No Excel, use \"Guardar como\" e escolha \"Livro do Excel (.xlsx)\".";
        return e.message;
    }

    async function prepareImport(file, isCurrent) {
        if (!/\.xlsx$/i.test(file.name)) throw new Error("Só são aceites ficheiros .xlsx. No Excel, use \"Guardar como\" e escolha \"Livro do Excel (.xlsx)\".");
        if (file.size > IMPORT_MAX_BYTES) throw new Error("O ficheiro é demasiado grande (máximo 5 MB).");
        await loadXlsxLib();
        var sheets = await window.readXlsxFile(file);
        var job = parseSheet(sheets[0].data);
        job.file = file.name;
        if (sheets.length > 1) job.notes.unshift("Só foi lida a primeira folha (\"" + sheets[0].sheet + "\").");
        if (!isCurrent()) return null;
        var err = await authError();
        var r = err ? { error: err } : await fetchAllItems(isCurrent, IMPORT_COLS);
        if (!isCurrent()) return null;
        if (r.error) throw new Error("Não foi possível comparar com o inventário: " + failReason(r.error) + ".");
        compareWithInventory(job, r.data);
        return job;
    }

    // Lê os títulos e valida cada linha
    function parseSheet(data) {
        function blank(row) { return row.every(function (c) { return c === null || String(c).trim() === ""; }); }
        var top = data.findIndex(function (row) { return !blank(row); });
        if (top < 0) throw new Error("A primeira folha do ficheiro está vazia.");
        var cols = {}, ignored = [], job = { rows: [], problems: [], notes: [], saving: false };
        data[top].forEach(function (c, i) {
            var title = String(c === null ? "" : c).trim();
            if (!title) return;
            var key = title.normalize("NFD").toLowerCase().replace(/[^a-z0-9 ]/g, "").trim();
            var field = IMPORT_HEADERS.hasOwnProperty(key) ? IMPORT_HEADERS[key] : null;
            if (!field) ignored.push(title);
            else if (field in cols) throw new Error("A coluna \"" + IMPORT_LABELS[field] + "\" aparece mais do que uma vez.");
            else cols[field] = i;
        });
        var missing = ["number", "name", "shelf"].filter(function (f) { return !(f in cols); });
        if (missing.length) throw new Error("Falta no ficheiro: " + missing.map(function (f) { return IMPORT_LABELS[f]; }).join(", ") + ". Os títulos das colunas têm de estar na primeira linha preenchida.");
        if (ignored.length) job.notes.push("Colunas ignoradas: " + ignored.join(", ") + ".");
        job.hasDesc = "description" in cols;

        var filled = 0;
        data.slice(top + 1).forEach(function (cells, i) {
            if (blank(cells)) return;
            if (++filled > IMPORT_MAX_ROWS) throw new Error("O ficheiro tem demasiadas linhas (máximo " + IMPORT_MAX_ROWS + ").");
            var row = { line: top + i + 2, description: "" }, errors = [];
            Object.keys(cols).forEach(function (f) {
                var v = cells[cols[f]];
                if (v === undefined) v = null;
                if (v instanceof Date) errors.push(IMPORT_LABELS[f] + " está como data; formate a célula como texto");
                else if (typeof v === "boolean") errors.push(IMPORT_LABELS[f] + " está como verdadeiro/falso; formate a célula como texto");
                else {
                    row[f] = v === null ? "" : String(v).trim();
                    if (!row[f] && f !== "description") errors.push("falta " + IMPORT_LABELS[f].toLowerCase() + " (célula vazia ou com erro)");
                    if (f === "number" && row[f] && (typeof v === "number" ? !Number.isSafeInteger(v) || v < 0 : /^-|^\d+[.,]\d+$/.test(row[f])))
                        errors.push("número inválido (" + row[f] + ")");
                }
            });
            if (errors.length) job.problems.push("Linha " + row.line + ": " + errors.join("; ") + ".");
            else job.rows.push(row);
        });
        if (!filled) throw new Error("O ficheiro só tem os títulos, sem itens.");
        return job;
    }

    function byNumber(list) {
        var m = new Map();
        list.forEach(function (x) {
            var k = String(x.number).trim();
            if (m.has(k)) m.get(k).push(x); else m.set(k, [x]);
        });
        return m;
    }
    function sameItem(it, row, hasDesc) {
        return String(it.name).trim() === row.name && String(it.shelf).trim() === row.shelf &&
            (!hasDesc || String(it.description || "").trim() === row.description);
    }

    // Separa os itens novos, os iguais aos que já existem e os repetidos, que precisam de uma escolha
    function compareWithInventory(job, items) {
        var existing = byNumber(items), groups = byNumber(job.rows), plain = new Map();
        job.ready = []; job.same = []; job.repeated = [];
        function remember(num) {
            if (!/^\d+$/.test(num)) return;
            var k = num.replace(/^0+(?=\d)/, "");
            if (!plain.has(k)) plain.set(k, new Set());
            plain.get(k).add(num);
        }
        existing.forEach(function (_, num) { remember(num); });
        groups.forEach(function (rows, num) {
            remember(num);
            var found = existing.get(num) || [];
            if (rows.length === 1 && !found.length) job.ready.push(rows[0]);
            else if (rows.length === 1 && found.length === 1 && sameItem(found[0], rows[0], job.hasDesc)) job.same.push(num);
            // Se já existe, por omissão mantém-se o atual; se só se repete no ficheiro, é preciso escolher
            else job.repeated.push({ number: num, rows: rows, existing: found, choice: found.length ? "none" : null });
        });
        plain.forEach(function (nums) {
            var list = Array.from(nums);
            if (list.length > 1 && list.some(function (x) { return groups.has(x); }))
                job.notes.push("Atenção: " + list.join(" e ") + " são tratados como números diferentes.");
        });
    }

    function importPlan(job) {
        var plan = { inserts: job.ready.slice(), replaces: [], undecided: 0 };
        job.repeated.forEach(function (g) {
            if (g.choice === null) plan.undecided++;
            else if (g.choice !== "none") {
                var row = g.rows[g.choice];
                if (g.existing.length) plan.replaces.push({ row: row, item: g.existing[0] });
                else plan.inserts.push(row);
            }
        });
        return plan;
    }

    // ----- Pré-visualização
    function plural(n, one, many) { return n + " " + (n === 1 ? one : many); }
    function describe(x) {
        return x.name + " · Prateleira " + x.shelf + (x.description ? " · " + x.description : "") + (x.sold ? " · JÁ SAIU" : "");
    }
    function listBlock(title, lines, cls) {
        var d = el("div", "imp-block" + (cls ? " " + cls : ""));
        d.appendChild(el("h3", null, title));
        var ul = el("ul");
        lines.forEach(function (t) { ul.appendChild(el("li", null, t)); });
        d.appendChild(ul);
        return d;
    }
    function button(cls, text, onclick) {
        var b = el("button", cls, text);
        b.type = "button";
        b.onclick = onclick;
        return b;
    }

    function repeatedBlock(job, changed) {
        var d = el("div", "imp-block");
        d.appendChild(el("h3", null, "Números repetidos (" + job.repeated.length + ")"));
        d.appendChild(el("p", "empty", "Escolha o que fazer em cada um. Os que já existem no inventário mantêm-se, a não ser que escolha substituir."));
        var radios = [];
        function choose(fn) {
            radios.forEach(function (r) { if (fn(r.group) === r.value) { r.input.checked = true; r.group.choice = r.value; } });
            changed();
        }
        var bulk = el("div", "imp-actions");
        if (job.repeated.some(function (g) { return g.existing.length === 1 && g.rows.length === 1; })) {
            bulk.appendChild(button("ghost", "Substituir todos os que já existem", function () {
                choose(function (g) { return g.existing.length === 1 && g.rows.length === 1 ? 0 : undefined; });
            }));
            bulk.appendChild(button("ghost", "Manter todos os que já existem", function () {
                choose(function (g) { return g.existing.length ? "none" : undefined; });
            }));
        }
        if (bulk.firstChild) d.appendChild(bulk);
        var box = el("div", "imp-scroll");
        job.repeated.forEach(function (g, gi) {
            var f = el("fieldset"), where = [];
            if (g.existing.length) where.push("já existe no inventário");
            if (g.rows.length > 1) where.push("repetido no ficheiro, linhas " + g.rows.map(function (r) { return r.line; }).join(", "));
            f.appendChild(el("legend", null, "Número " + g.number + ": " + where.join(" e ")));
            function option(value, text) {
                var l = el("label"), input = document.createElement("input");
                input.type = "radio";
                input.name = "imp-" + gi;
                input.checked = g.choice === value;
                input.onchange = function () { g.choice = value; changed(); };
                l.appendChild(input);
                l.appendChild(el("span", null, text));
                f.appendChild(l);
                radios.push({ group: g, value: value, input: input });
            }
            option("none", g.existing.length ? "Manter o atual: " + g.existing.map(describe).join(" / ") : "Não importar nenhuma");
            if (g.existing.length > 1) {
                f.appendChild(el("p", "empty", "Há " + g.existing.length + " itens com este número no inventário, por isso não é possível substituir."));
            } else g.rows.forEach(function (r, ri) {
                option(ri, (g.existing.length ? "Substituir pela linha " : "Usar a linha ") + r.line + ": " + describe(r));
            });
            box.appendChild(f);
        });
        d.appendChild(box);
        return d;
    }

    function readyBlock(job) {
        var d = el("details", "imp-block");
        d.appendChild(el("summary", null, "Ver " + plural(job.ready.length, "item novo", "itens novos")));
        var box = el("div", "imp-scroll"), table = el("table"), head = el("tr"), body = el("tbody");
        ["Linha", "Número", "Nome", "Prateleira", "Descrição"].forEach(function (t) { head.appendChild(el("th", null, t)); });
        body.appendChild(head);
        job.ready.forEach(function (r) {
            var tr = el("tr");
            [r.line, r.number, r.name, r.shelf, r.description].forEach(function (v) { tr.appendChild(el("td", null, v)); });
            body.appendChild(tr);
        });
        table.appendChild(body);
        box.appendChild(table);
        d.appendChild(box);
        return d;
    }

    function renderPreview() {
        var job = imp, box = $("imp-panel");
        box.textContent = "";
        box.hidden = false;
        box.appendChild(el("h3", null, "Pré-visualização: " + job.file));
        box.appendChild(el("p", null, plural(job.ready.length, "item novo", "itens novos") + " · " +
            plural(job.repeated.length, "número repetido", "números repetidos") + " · " +
            plural(job.problems.length, "linha com problemas", "linhas com problemas") + ". Ainda nada foi gravado."));
        if (job.notes.length) box.appendChild(listBlock("Avisos", job.notes));
        if (job.problems.length) box.appendChild(listBlock("Linhas que não serão importadas (" + job.problems.length + ")", job.problems, "bad"));
        var status = el("p", "imp-status"), go = button("primary", "", runImport);
        function changed() {
            var plan = importPlan(job), parts = [];
            if (plan.inserts.length) parts.push("Importar " + plural(plan.inserts.length, "item", "itens"));
            if (plan.replaces.length) parts.push((parts.length ? "e substituir " : "Substituir ") + plan.replaces.length);
            go.textContent = parts.join(" ") || "Nada para importar";
            go.disabled = !parts.length || plan.undecided > 0;
            status.textContent = plan.undecided ? "Falta escolher em " + plural(plan.undecided, "número repetido", "números repetidos") + "."
                : plan.replaces.length ? "Vai alterar no inventário os números: " + plan.replaces.map(function (r) { return r.row.number; }).join(", ") + "." : "";
        }
        if (job.repeated.length) box.appendChild(repeatedBlock(job, changed));
        if (job.same.length) box.appendChild(listBlock("Já existem e são iguais (nada a fazer)", [job.same.join(", ")]));
        if (job.ready.length) box.appendChild(readyBlock(job));
        box.appendChild(status);
        var actions = el("div", "imp-actions");
        actions.appendChild(go);
        actions.appendChild(button("ghost", "Cancelar", resetImport));
        box.appendChild(actions);
        changed();
        box.scrollIntoView({ block: "nearest" });
    }

    // ----- Gravação
    async function runImport() {
        var job = imp;
        if (!job || job.saving || !canManage()) return;
        var plan = importPlan(job);
        if (plan.undecided) return;
        job.saving = true;
        function alive() { return imp === job && me && canManage(); }
        $("imp-btn").disabled = true;
        $("imp-panel").querySelectorAll("button, input").forEach(function (x) { x.disabled = true; });
        say("imp-msg", "A verificar números...");

        // O inventário pode ter mudado desde a pré-visualização
        var now = await inventory(alive);
        if (!alive()) return;
        if (now.error) {
            job.saving = false;
            $("imp-btn").disabled = false;
            renderPreview();
            say("imp-msg", "Nada foi importado: " + failReason(now.error) + ".", true);
            return;
        }
        var rep = { inserted: [], replaced: [], skipped: [], failed: [], unknown: [] };
        job.repeated.forEach(function (g) {
            if (g.choice === "none") rep.skipped.push([g.existing.length ? "Mantido o que já existia" : "Escolheu não importar", g.number]);
        });
        job.same.forEach(function (num) { rep.skipped.push(["Já existia igual", num]); });
        var numbers = byNumber(now.data), ids = new Map();
        now.data.forEach(function (i) { ids.set(i.id, i); });
        var inserts = plan.inserts.filter(function (r) {
            if (!numbers.has(r.number)) return true;
            rep.skipped.push(["Adicionado por outra pessoa entretanto, não foi alterado", r.number]);
        });
        var replaces = plan.replaces.filter(function (x) {
            var cur = ids.get(x.item.id);
            if (cur && JSON.stringify(cur) === JSON.stringify(x.item)) return true;
            rep.skipped.push(["O item mudou ou foi apagado entretanto, não foi substituído", x.row.number]);
        });

        // Ao primeiro erro para; "unsure" são os pedidos que falharam mas podem ter chegado à base de dados
        var error = null, unsure = [], done = 0, total = inserts.length + replaces.length;
        while (inserts.length && !error) {
            var part = inserts.splice(0, IMPORT_BATCH);
            say("imp-msg", "A gravar " + done + " de " + total + "...");
            var ins = await sb.from("items").insert(part.map(function (r) {
                return { name: r.name, number: r.number, shelf: r.shelf, description: r.description, created_by: me.id };
            }));
            if (!alive()) return;
            if (ins.error) { error = ins.error; part.forEach(function (r) { unsure.push({ row: r }); }); }
            else part.forEach(function (r) { rep.inserted.push(r.number); });
            done += part.length;
        }
        while (replaces.length && !error) {
            var group = replaces.splice(0, 5);
            say("imp-msg", "A gravar " + done + " de " + total + "...");
            var results = await Promise.all(group.map(function (x) {
                var upd = { name: x.row.name, shelf: x.row.shelf };
                if (job.hasDesc) upd.description = x.row.description;
                return sb.from("items").update(upd).eq("id", x.item.id).select("id");
            }));
            if (!alive()) return;
            results.forEach(function (r, i) {
                if (r.error) { error = r.error; unsure.push(group[i]); }
                else if (!r.data.length) rep.failed.push(["Não foi substituído: já não existe ou não tem permissão", group[i].row.number]);
                else rep.replaced.push(group[i].row.number);
            });
            done += group.length;
        }
        if (unsure.length) {
            say("imp-msg", "A confirmar o que ficou gravado...");
            var after = await inventory(alive);
            if (!alive()) return;
            var stored = after.error ? null : byNumber(after.data);
            unsure.forEach(function (x) {
                var num = x.row.number;
                if (!stored) { rep.unknown.push(num); return; }
                var ok = (stored.get(num) || []).some(function (i) {
                    return (x.item ? i.id === x.item.id : i.created_by === me.id) && sameItem(i, x.row, job.hasDesc);
                });
                if (ok) (x.item ? rep.replaced : rep.inserted).push(num);
                else rep.failed.push(["Não foi gravado: " + failReason(error), num]);
            });
        }
        inserts.forEach(function (r) { rep.failed.push(["Não chegou a ser enviado", r.number]); });
        replaces.forEach(function (x) { rep.failed.push(["Não chegou a ser substituído", x.row.number]); });

        imp = null;
        $("imp-btn").disabled = false;
        say("imp-msg", "");
        renderReport(job, rep);
        notify({ type: "data" });
        loadItems();
    }
    async function inventory(isCurrent) {
        var err = await authError();
        return err ? { error: err } : fetchAllItems(isCurrent, IMPORT_COLS);
    }

    function failReason(e) {
        if (e.code === "42501") return "sem permissão";
        if (e.code === "23505") return "o número já existe";
        return /fetch|network|load failed/i.test(e.message) ? "sem ligação" : e.message;
    }
    // [["motivo", "101"], ["motivo", "102"]] → ["motivo: 101, 102"]
    function byReason(list) {
        var m = new Map();
        list.forEach(function (x) { m.set(x[0], (m.get(x[0]) || []).concat(x[1])); });
        return Array.from(m, function (x) { return x[0] + ": " + x[1].join(", ") + "."; });
    }
    function renderReport(job, rep) {
        var box = $("imp-panel"), bad = rep.failed.length || rep.unknown.length;
        box.textContent = "";
        box.appendChild(el("h3", null, bad ? "Importação incompleta" : "Importação concluída"));
        box.appendChild(el("p", null, "Inseridos: " + rep.inserted.length + " · Substituídos: " + rep.replaced.length +
            " · Ignorados: " + (rep.skipped.length + job.problems.length) + " · Falharam: " + rep.failed.length +
            (rep.unknown.length ? " · Por confirmar: " + rep.unknown.length : "")));
        if (rep.unknown.length) box.appendChild(listBlock("Por confirmar: sem ligação para saber se ficaram gravados", [rep.unknown.join(", ")], "bad"));
        if (rep.failed.length) box.appendChild(listBlock("Falharam", byReason(rep.failed), "bad"));
        if (bad) box.appendChild(el("p", "empty", "Pode importar outra vez o mesmo ficheiro: os itens já gravados são reconhecidos e não se repetem."));
        if (rep.replaced.length) box.appendChild(listBlock("Substituídos", [rep.replaced.join(", ")]));
        if (rep.skipped.length || job.problems.length) box.appendChild(listBlock("Ignorados", byReason(rep.skipped).concat(job.problems)));
        var actions = el("div", "imp-actions");
        actions.appendChild(button("ghost", "Fechar", resetImport));
        box.appendChild(actions);
        box.scrollIntoView({ block: "nearest" });
    }

    // ---------- Utilizadores (só admin) ----------
    async function loadUsers() {
        var t = ++seq.users;
        var err = await authError();
        var r = err ? { error: err } : await sb.from("profiles").select("id,name,email,role").order("email");
        if (t !== seq.users) return;
        if (r.error) return r.error;
        draw($("u-list"), "users", r.data.map(function (p) {
            return { key: p.id, sig: JSON.stringify(p), build: function () { return userRow(p); } };
        }));
    }
    function userRow(p) {
        var isMe = p.id === me.id;
        var row = el("div", isMe ? "item me" : "item");
        var left = el("div", "left");
        left.appendChild(el("div", "avatar", initials(p.name || p.email || "?")));
        var info = el("div", "info");
        var title = el("strong", null, p.name || p.email || "(sem nome)");
        if (isMe) title.appendChild(el("span", "me-badge", "Euzinh@"));
        info.appendChild(title);
        if (p.name) info.appendChild(el("span", null, p.email || ""));
        left.appendChild(info);
        row.appendChild(left);

        if (pendingRoles[p.id] === p.role) delete pendingRoles[p.id];
        var sel = document.createElement("select");
        [["utilizador", "Utilizador"], ["gestor", "Gestor"], ["admin", "Administrador"]].forEach(function (o) {
            var op = document.createElement("option");
            op.value = o[0];
            op.textContent = o[1];
            if (o[0] === (pendingRoles[p.id] || p.role)) op.selected = true;
            sel.appendChild(op);
        });
        sel.disabled = isMe;
        sel.onchange = function () {
            if (sel.value === p.role) delete pendingRoles[p.id];
            else pendingRoles[p.id] = sel.value;
        };

        var save = el("button", "ghost", "Guardar");
        save.type = "button";
        save.disabled = isMe;
        save.onclick = async function () {
            var novo = sel.value;
            var u = await sb.from("profiles").update({ role: novo }).eq("id", p.id).select();
            if (u.error) { say("users-msg", "Erro: " + u.error.message, true); return; }
            if (!u.data || !u.data.length) { say("users-msg", "Não foi possível alterar o papel.", true); return; }
            if (pendingRoles[p.id] === novo) delete pendingRoles[p.id];
            say("users-msg", (p.email || "Utilizador") + " passou a " + roleLabel(novo) + ".");
            notify({ type: "data" });
            loadUsers();
        };

        var controls = el("div", "controls");
        controls.appendChild(sel);
        controls.appendChild(save);
        row.appendChild(controls);
        return row;
    }

    var LOADERS = { search: loadSearch, manage: loadItems, users: loadUsers };
})();