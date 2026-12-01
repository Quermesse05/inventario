(function () {
    var sb = window.supabase.createClient(
        "https://hhjqkdyskvsbpdrwlzwy.supabase.co",
        "sb_publishable_osHd6xlbD4wCTqLnI1AgZQ_h9nqQKpM"
    );
    var MAX_RANGE = 1000;
    var SITE_URL = "https://madalena13.github.io/inventario/";
    var me = null, role = null, allItems = [];

    function $(id) { return document.getElementById(id); }
    function norm(s) { return String(s == null ? "" : s).trim().toLowerCase(); }
    function el(tag, cls, text) {
        var n = document.createElement(tag);
        if (cls) n.className = cls;
        if (text != null) n.textContent = text;
        return n;
    }
    function say(id, text, isErr) {
        var m = $(id);
        m.textContent = text || "";
        m.className = "msg" + (isErr ? " error" : "");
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

    function initials(s) {
        var parts = String(s).trim().split(/[\s@.]+/).filter(Boolean);
        if (!parts.length) return "?";
        return (parts[0][0] + (parts.length > 1 ? parts[1][0] : "")).toUpperCase();
    }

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
        var r = await sb.auth.signInWithPassword({ email: $("l-email").value.trim(), password: $("l-pass").value });
        if (r.error) say("auth-msg", traduzir(r.error.message), true);
    });

    $("form-signup").addEventListener("submit", async function (e) {
        e.preventDefault();
        say("auth-msg", "A criar conta...");
        var r = await sb.auth.signUp({ email: $("s-email").value.trim(), password: $("s-pass").value, options: { emailRedirectTo: SITE_URL, data: { name: $("s-name").value.trim() } } });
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

    $("logout").onclick = function () { sb.auth.signOut(); };

    $("who-avatar").onclick = function (e) {
        e.stopPropagation();
        $("user-bar").classList.toggle("open");
    };
    document.addEventListener("click", function (e) {
        if (!$("user-bar").contains(e.target)) $("user-bar").classList.remove("open");
    });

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

    async function handleSession(session) {
        if (!session) { me = null; role = null; showAuth(); return; }
        var user = session.user;
        var r = await sb.from("profiles").select("role,name").eq("id", user.id).maybeSingle();
        if (r.error || !r.data) {
            showAuth();
            say("auth-msg", "Não foi possível carregar o seu perfil. Fale com o administrador.", true);
            await sb.auth.signOut();
            return;
        }
        me = user;
        role = r.data.role;
        var nome = r.data.name || user.email;
        $("who-avatar").textContent = initials(nome);
        $("who-avatar").className = "avatar role-" + role;
        $("who-name").textContent = nome;
        $("who-email").textContent = r.data.name ? user.email : "";
        $("who-role").textContent = roleLabel(role);
        $("who-role").className = "role-pill role-" + role;
        $("tab-manage").hidden = !canManage();
        $("tab-users").hidden = role !== "admin";
        showApp();
        setTab("search");
    }

    // Deferido para evitar chamadas ao Supabase dentro do callback de auth
    var recovering = false;

    function showNewPass() {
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
        VIEWS.forEach(function (k) {
            $("view-" + k).hidden = k !== name;
            $("tab-" + k).classList.toggle("active", k === name);
        });
        say("app-msg", "");
        if (name === "manage") loadItems();
        if (name === "users") loadUsers();
    }
    $("tab-search").onclick = function () { setTab("search"); };
    $("tab-manage").onclick = function () { setTab("manage"); };
    $("tab-users").onclick = function () { setTab("users"); };

    // ---------- Botão de apagar (reutilizado) ----------
    function deleteButton(it, after) {
        var b = el("button", "ghost danger", "Apagar este item");
        b.type = "button";
        var armed = false;
        b.onclick = async function () {
            if (!armed) {
                armed = true;
                b.textContent = "Confirmar: apagar " + it.name + " (nº " + it.number + ")";
                return;
            }
            b.disabled = true;
            var r = await sb.from("items").delete().eq("id", it.id);
            if (r.error) {
                say("app-msg", "Não foi possível apagar: " + r.error.message, true);
                b.disabled = false;
                return;
            }
            say("app-msg", "Item apagado: " + it.name + " (nº " + it.number + ").");
            after();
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
            after();
        };
        return b;
    }

    // ---------- Procurar ----------
    async function doSearch() {
        var raw = $("s-number").value.trim();
        var box = $("s-result");
        box.textContent = "";
        if (!raw) { box.appendChild(el("p", "empty", "Escreva um número para procurar.")); return; }
        var r = await sb.from("items").select("*").eq("number", raw);
        if (r.error) { say("app-msg", "Erro na procura: " + r.error.message, true); return; }
        if (!r.data.length) { box.appendChild(el("p", "empty", "Nenhum item com o número " + raw + ".")); return; }
        r.data.forEach(function (it) {
            var card = el("div", "result");
            card.appendChild(el("h2", it.sold ? "sold" : null, it.name));
            if (it.sold) card.appendChild(el("span", "badge", "JÁ SAIU"));
            var meta = el("div", "meta");
            var a = el("span"); a.appendChild(document.createTextNode("Número: ")); a.appendChild(el("strong", null, it.number));
            var b = el("span"); b.appendChild(document.createTextNode("Prateleira: ")); b.appendChild(el("strong", null, it.shelf));
            meta.appendChild(a); meta.appendChild(b);
            card.appendChild(meta);
            card.appendChild(el("div", "desc", it.description || "Sem descrição."));
            if (canManage()) card.appendChild(soldButton(it, doSearch));
            box.appendChild(card);
        });
    }
    $("s-btn").onclick = doSearch;
    $("s-number").addEventListener("keydown", function (e) { if (e.key === "Enter") doSearch(); });

    // ---------- Gerir: lista ----------
    async function loadItems() {
        var r = await sb.from("items").select("*");
        if (r.error) { say("app-msg", "Erro ao carregar itens: " + r.error.message, true); return; }
        allItems = r.data.sort(sortNums);
        renderList();
    }
    function renderList() {
        var f = norm($("l-filter").value);
        var box = $("l-items");
        box.textContent = "";
        var hojeStr = new Date().toDateString();
        var vendidosHoje = allItems.filter(function (i) { return i.sold && i.sold_at && new Date(i.sold_at).toDateString() === hojeStr; }).length;
        var totalVendidos = allItems.filter(function (i) { return i.sold; }).length;
        box.appendChild(el("p", "empty", "Já saíram hoje: " + vendidosHoje + " · Já saíram no total: " + totalVendidos + " · Itens no inventário: " + allItems.length));
        var estado = $("l-estado").value;
        var list = allItems.filter(function (i) {
            if (estado === "vendidos" && !i.sold) return false;
            if (estado === "por-vender" && i.sold) return false;
            if (estado === "hoje" && !(i.sold && i.sold_at && new Date(i.sold_at).toDateString() === new Date().toDateString())) return false;
            return !f || norm(i.name).indexOf(f) >= 0 || norm(i.number).indexOf(f) >= 0 || norm(i.shelf).indexOf(f) >= 0;
        });
        if (!list.length) {
            box.appendChild(el("p", "empty", allItems.length ? "Nada corresponde ao filtro." : "Ainda não há itens."));
            return;
        }
        list.forEach(function (it) {
            var row = el("div", "item");
            var info = el("div", "info");
            info.appendChild(el("strong", it.sold ? "sold" : null, it.name + (it.sold ? "  · JÁ SAIU" : "")));
            info.appendChild(el("span", null, "Nº " + it.number + " · Prateleira " + it.shelf));
            row.appendChild(info);
            row.appendChild(soldButton(it, loadItems));
            row.appendChild(deleteButton(it, loadItems));
            box.appendChild(row);
        });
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
        loadItems();
    });

    // ---------- Utilizadores (só admin) ----------
    async function loadUsers() {
        var box = $("u-list");
        box.textContent = "";
        var r = await sb.from("profiles").select("id,name,email,role").order("email");
        if (r.error) { say("users-msg", "Erro: " + r.error.message, true); return; }
        r.data.forEach(function (p) {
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

            var sel = document.createElement("select");
            [["utilizador", "Utilizador"], ["gestor", "Gestor"], ["admin", "Administrador"]].forEach(function (o) {
                var op = document.createElement("option");
                op.value = o[0];
                op.textContent = o[1];
                if (o[0] === p.role) op.selected = true;
                sel.appendChild(op);
            });
            sel.disabled = isMe;

            var save = el("button", "ghost", "Guardar");
            save.type = "button";
            save.disabled = isMe;
            save.onclick = async function () {
                var u = await sb.from("profiles").update({ role: sel.value }).eq("id", p.id).select();
                if (u.error) { say("users-msg", "Erro: " + u.error.message, true); return; }
                if (!u.data || !u.data.length) { say("users-msg", "Não foi possível alterar o papel.", true); return; }
                say("users-msg", (p.email || "Utilizador") + " passou a " + roleLabel(sel.value) + ".");
            };

            var controls = el("div", "controls");
            controls.appendChild(sel);
            controls.appendChild(save);
            row.appendChild(controls);
            box.appendChild(row);
        });
    }
})();