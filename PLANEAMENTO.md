# Planeamento: sessão, atualização dos dados e perfil em mobile

Cada parte tem uma explicação **sem código** e, onde ajuda, o **código** principal. Alguns excertos estão encurtados; a versão completa está nos ficheiros.

| Parte | Objetivo | Ficheiros | Estado |
|---|---|---|---|
| 1. Sessão | Terminar após 2 dias sem uso | `script.js` | Feito, testado em simulação |
| 2. Dados | Ver as alterações dos outros sem recarregar | `script.js` | Feito, testado em simulação |
| 3. Perfil em mobile | "Sair" sempre à mão e menu fácil de usar | `index.html`, `style.css`, `script.js` | Feito, falta testar num iPhone |
| 4. Publicação | Confirmar o Supabase real e publicar | nenhum | Por fazer |

**Regras seguidas:** sem dependências novas, sem Realtime (plano Free), sem alterar o `indexTodo.html`, as credenciais ou a configuração do Supabase, e sem mudar o aspeto em desktop.

---

## 1. Sessão

### Sem código

1. Quando alguém entra, guarda-se a hora no browser. Todos os separadores usam a mesma hora.
2. Cada clique, toque, tecla ou scroll feito pela pessoa atualiza essa hora. A consulta automática e a renovação do token não contam.
3. O prazo é verificado ao abrir, ao voltar à página, a cada 30 segundos e antes de cada ação.
4. Passados 2 dias, os dados são limpos e todos os separadores voltam ao login, mesmo sem rede.
5. Se um clique só acontecer depois do prazo, a ação não é executada.
6. Uma sessão sem hora guardada conta como expirada. Por isso, **na primeira visita após a publicação, todos têm de entrar de novo**.

### Código

A regra do prazo:

```js
var IDLE_MS = 2 * 24 * 60 * 60 * 1000;

function isIdle() {
    var t = parseInt(lsGet(ACTIVITY_KEY), 10);
    return isNaN(t) || Math.abs(Date.now() - t) >= IDLE_MS;
}
```

Primeiro verifica-se o prazo e só depois se regista a atividade:

```js
function onActivity(e) {
    if (!isActive()) return;
    if (expireIfIdle()) {
        if (e.cancelable) e.preventDefault();
        e.stopImmediatePropagation();
        return;
    }
    // ...regista a nova hora, no máximo uma vez por segundo
}
```

Há um só caminho para terminar a sessão, usado pelo botão "Sair" e pela expiração:

```js
function endSession(text) {
    leave(text);                                  // limpa os dados e mostra o login
    lsDel(ACTIVITY_KEY);                          // a sessão deixa de ser válida
    notify({ type: "signed-out", text: text });   // avisa os outros separadores
    // ...depois faz signOut({ scope: "local" })
}
```

---

## 2. Atualização dos dados

### Sem código

| Situação | O que acontece |
|---|---|
| Alteração noutro separador do mesmo browser | Aparece logo |
| Alteração noutro dispositivo | Aparece em até 30 segundos, com a página visível |
| Página escondida | Não consulta; atualiza assim que se regressa |
| Falha de rede | Mantém os últimos dados e mostra um aviso |
| Mais de 1000 itens | A lista é lida por páginas até ao fim |
| Papel mudado por um administrador | Os separadores disponíveis ajustam-se sozinhos |
| Apagar sem efeito | Mostra "Nada foi apagado" em vez de "Item apagado" |

Uma atualização só mexe nas linhas que mudaram. Mantêm-se os filtros, a confirmação de apagar, os formulários a meio e os papéis por guardar. A pesquisa repete o último número procurado, e não o que está a ser escrito.

### Código

Verificação periódica, com o prazo da sessão sempre primeiro:

```js
function check(force) {
    if (expireIfIdle() || document.hidden) return;
    if (pendingSession) handleSession(pendingSession);
    else refresh(force);
}
setInterval(function () { check(false); }, POLL_MS); // 30 segundos
```

Paginação a partir do último `id`, para não saltar linhas se alguém apagar itens a meio:

```js
var q = sb.from("items")
    .select("id,number,name,shelf,sold,sold_at", { count: "exact" })
    .order("id").limit(PAGE_SIZE);
if (all.length) q = q.gt("id", all[all.length - 1].id);
```

Respostas antigas são ignoradas com um número de ordem:

```js
var t = ++seq.manage;
// ...consulta ao Supabase
if (t !== seq.manage) return; // já houve um pedido mais recente
```

### Problema encontrado nos testes

Se a renovação do token falhasse, a biblioteca do Supabase enviava o pedido como anónimo. Com RLS, a resposta podia vir vazia, como se o inventário tivesse sido apagado. Esses pedidos são agora recusados e tratados como falha de rede:

```js
if (String(url).indexOf("/rest/v1/") >= 0 && (!auth || auth.indexOf("Bearer sb_publishable_") === 0)) {
    return Promise.reject(new Error("sessão indisponível"));
}
```

---

## 3. Perfil em mobile (até 560 px)

### Sem código

- "Sair" está no cabeçalho, sem ser preciso abrir o menu. O cabeçalho não acompanha o scroll.
- O avatar tem uma seta que roda quando o menu está aberto.
- O menu fecha ao tocar fora, ao tocar de novo no avatar ou com Escape.
- Todos os botões têm pelo menos 44 px de altura.

### Código

O iPhone pode não enviar `click` ao tocar numa zona vazia, por isso usa-se também `pointerdown`:

```js
["pointerdown", "click"].forEach(function (t) {
    document.addEventListener(t, function (e) {
        if (!$("user-bar").contains(e.target)) closeMenu();
    });
});
```

```css
@media (max-width: 560px) {
  button { min-height: 44px; }
  #user-bar.open .avatar::after { transform: rotate(180deg); } /* seta */
}
```

---

## 4. Testes

Feitos no Chrome, com a biblioteca real do Supabase, um servidor simulado e relógio controlado. As 98 verificações passam.

| Cenário | Verificado em simulação | Falta confirmar |
|---|---|---|
| Antes e depois dos 2 dias | Sim | |
| Dois separadores, com e sem BroadcastChannel | Sim | |
| 2503 itens, com limite de 1000 e de 400 linhas | Sim | "Max rows" real |
| Item eliminado durante uma pesquisa | Sim | |
| Página oculta e falha de rede | Sim | Rede móvel real |
| Entrada por link de email | Sim | Emails reais |
| 320, 375 e 430 px | Sim | iPhone com Safari |
| 1200 px igual ao original | Sim | |
| Permissões por papel | Só na interface | RLS real |

---

## 5. Antes de publicar

- [ ] Supabase: ver o valor de **Max rows** da API.
- [ ] RLS de `items`: só gestores e administradores adicionam, alteram e apagam.
- [ ] RLS de `profiles`: só administradores mudam papéis, e ninguém muda o seu próprio.
- [ ] Confirmar que o `SITE_URL` no `script.js` é o endereço onde o site está publicado. É para lá que vão os links dos emails.
- [ ] Testar o menu do perfil num iPhone.
- [ ] Testar com dois telemóveis: riscar um item num e vê-lo mudar no outro.
- [ ] Avisar a equipa de que terá de entrar de novo.
- [ ] Fazer commit e publicar.

## 6. Limitações

- O prazo de 2 dias é controlado no browser, não no servidor.
- Cada gestor com a lista aberta descarrega-a toda a cada 30 segundos. Convém vigiar o tráfego no plano Free. Se for demasiado, a solução mais simples é aumentar `POLL_MS`.
