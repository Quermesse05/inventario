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
        if (!canManage()) { seq.manage++; allItems = []; itemsLoaded = false; armed = {}; draw($("l-items"), "manage", []); }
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
        card.appendChild(el("h2", it.sold ? "sold" : null, it.name));
        if (it.sold) card.appendChild(el("span", "badge", "JÁ SAIU"));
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
    async function fetchAllItems(isCurrent) {
        var all = [];
        while (isCurrent()) {
            var q = sb.from("items").select("id,number,name,shelf,sold,sold_at", { count: "exact" }).order("id").limit(PAGE_SIZE);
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