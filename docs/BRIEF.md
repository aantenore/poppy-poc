# Brief PoC Poppy: ecommerce enterprise distribuito

> Brief originale, conservato com'era. Il perimetro attuale della demo (quattro percorsi: catalogo, carrello e checkout, storico ordini, reso) e cosa è stato tolto sono in `docs/DECISIONS.md`, D62 e D63.

## Decisioni già prese (vincolanti)

- **Due brand**: `aurora-outdoor.localhost` e `aurora-home.localhost`, server di login condiviso. Il secondo brand è nel perimetro di M6, non opzionale. S9 resta COULD.
- **Confronto "senza Poppy"**: incluso come modalità opzionale del pannello, etichettata chiaramente come stima, solo numeri misurati nel PoC.

---

### 1. Ruolo e obiettivo

Sei l'implementatore di un PoC. Costruisci un sistema eseguibile in locale che dimostra, con una simulazione guidata, il valore del **Personal Agent Protocol (Poppy) 1.0** in un caso d'uso di **ecommerce enterprise distribuito**.

Il pubblico sono architetti e responsabili tecnici. Alla fine devono capire in 10 minuti: cosa un assistente AI può fare con un negozio senza integrazioni su misura, con quali permessi, cosa succede quando qualcosa va storto, e perché per l'azienda è controllabile.

Non implementare un prodotto. Implementa il minimo vero che regge una dimostrazione credibile: protocollo reale, dati finti.

### 2. Cos'è Poppy (orientamento, non autorevole)

Poppy è uno standard aperto (Apache-2.0) che dice come un **Personal Agent (PA)**, l'assistente AI dell'utente, parla con una **Company** (il negozio) per conto dell'utente.

- **Discovery:** la Company pubblica `https://{domain}/.well-known/poppy.json`. `organization.domain` deve coincidere con l'host che lo serve. Il file elenca i canali: API OpenAPI e MCP (`apis`), assistente della Company in chat (`agent.protocols`), sito (`web`), compiti esclusi e guide (`tasks`), scope disponibili (`auth.scopes`, `auth.scope_hints`).
- **Identità del PA:** ogni chiamata porta l'header `Poppy-Session` (un JWT `poppy-session+jwt`, firmato ES256 con una chiave delegata) e `Poppy-Version`. Il `client_id` del PA è un URL che punta a un client metadata document con `jwks_uri` e `redirect_uris`. La Company lo legge e verifica il JWT. È l'unico caso in cui la Company chiama il PA.
- **Il Session header non dà accesso all'account.** Da solo identifica un PA per un utente anonimo.
- **Login:** OAuth. Il server di login si scopre così: `/.well-known/oauth-protected-resource` (RFC 9728) sul dominio, poi `/.well-known/oauth-authorization-server` (RFC 8414) sull'issuer. Preferito il Direct Sign-In (authorization code + PKCE, PAR opzionale, `prompt=consent`); alternativa il Device Sign-In. Il PA si autentica con `private_key_jwt`. Gli scope sono definiti dalla Company; l'unico scope definito dal protocollo è `poppy:browser-sign-in`.
- **Canali:** OpenAPI, MCP (token emesso per quella risorsa), assistente della Company (POST sull'endpoint, `/messages`, `GET /events`, `/handoff`, `/close`, evento `authorization` con `insufficient_scope`), sito (il browser del PA si unisce alla Session con un codice monouso e un cookie), `tasks.endpoint` (`excluded_tasks`, `skill_index`, `feedback`).
- **Sicurezza:** il contenuto della Company è dato, mai istruzione né consenso. Token, JWT, chiavi, codici non devono mai finire nel contesto di un modello.

**Regola d'oro:** questa sintesi può contenere imprecisioni. La fonte di verità è la spec: https://personalagentprotocol.org/docs/1.0/spec (più estensioni e guide sotto `/docs/1.0/`). In caso di dubbio vince la spec. Non inventare campi, errori o endpoint. Nel codice cita la sezione della spec che implementi.

### 3. Materiale da usare (obbligatorio, non reinventare)

1. Kit Company: https://personalagentprotocol.org/kit/company. Repository: https://github.com/personal-agent-protocol/personal-agent-protocol. Scarica la skill `implement-personal-agent-protocol` (zip sul sito del kit) e **segui il suo workflow e le sue milestone**.
2. Validatore del kit (Node 22.18+, nessuna dipendenza; comandi `help`, `survey`, `check` con `--milestone` e `--design`, `report`): è il Personal Agent di prova indipendente. Il PoC deve passarlo. Usa anche `checklist.md` del kit per ciò che il validatore non testa.
3. Prima di scrivere codice: leggi spec e skill, poi produci `docs/PLAN.md` (1 pagina) con: cosa esiste già e riusi, cosa costruisci, scelte tecniche con pro/contro, rischi.

### 4. Caso d'uso: Aurora Retail Group (finto)

Gruppo retail enterprise con due brand, ciascuno col proprio dominio, e un'architettura a servizi con team diversi.

- Brand: `aurora-outdoor.localhost` e `aurora-home.localhost` (dominio = host che serve `poppy.json`, quindi **due** `poppy.json`).
- Un solo server di login per il gruppo. Nei suoi metadati `protected_resources` elenca entrambi i domini (la spec richiede che includa `https://{organization.domain}`).
- **Poppy Gateway** per brand: unico punto esposto. Serve `poppy.json`, il protected resource metadata, le API OpenAPI, il server MCP, l'endpoint dell'assistente, il `tasks.endpoint`. Verifica Session JWT e access token, applica gli scope, inoltra ai servizi interni.
- **Servizi interni** (processi separati, ognuno con i propri dati finti):
  - `catalog`: prodotti e prezzi.
  - `inventory`: scorte per magazzino centrale e negozi.
  - `orders` (OMS): ordini e stati.
  - `returns`: resi e cambi.
  - `payments`: rimborsi (PSP simulato, con fault injection).
  - `loyalty`: punti cliente.
  - `shipping`: etichette di reso (corriere simulato).
  - `contact-center`: operatori umani simulati per il passaggio a persona.
- **Collettore di audit:** ogni componente invia eventi strutturati (id Session, client del PA, scope, esito, servizio) a un servizio `audit`. Niente stack di osservabilità pesante.
- Protocollo tra gateway e servizi interni: HTTP con token di servizio e contesto propagato (`sid`, utente, scope concessi). I servizi interni **rifanno** il controllo dello scope (zero trust), non si fidano del solo gateway.
- **Attori finti:** utente Marta Rossi; "Demo Agent" (PA completo, con le sue chiavi e il suo client metadata document); un secondo PA "Agente B" con consenso più ristretto.

**Scope (esempio, da raffinare con la spec):** `orders:read`, `returns:create`, `addresses:write`, `loyalty:read`, più `poppy:browser-sign-in`. Compila `scope_hints` con i valori ammessi dalla spec.

### 5. Scenari della simulazione

Ogni scenario è eseguibile da un pulsante, automatizzato da un test, e mostra nel pannello di controllo chi chiama chi, con quale credenziale, cosa risponde, cosa abilita.

**Priorità MUST**

- **S1 Fiducia e discovery.** Il Demo Agent scopre il brand, controlla dominio e issuer. Variante: un dominio imitatore con stesso `poppy.json` ma issuer non coerente viene rifiutato dal PA. *Mostra: non basta un file per fidarsi.*
- **S3 Rifiuto guidato.** Chiamata agli ordini senza token: 401 con lo scope richiesto. In chat l'assistente della Company risponde con evento `authorization` / `insufficient_scope`. *Mostra: il negozio dice esattamente cosa manca.*
- **S4 Consenso minimo e incrementale.** Login con solo `orders:read`: lettura ok, creazione reso 403. Nuovo login richiedendo di nuovo tutti gli scope necessari: ok. *Mostra: privilegio minimo, il consenso lo dà l'utente, non l'agente.*
- **S5 Reso orchestrato su servizi distribuiti.** "Rendi la giacca dell'ordine #1042." Il gateway coordina `orders`, `returns`, `payments`, `inventory`, `loyalty`, `shipping` con un'unica richiesta del PA. Mostra la traccia completa con `sid` propagato. Usa gli `id` di richiesta del protocollo per l'idempotenza: stesso id e stesso corpo restituisce la stessa risposta, stesso id con corpo diverso dà `request_id_conflict`. Fault injection: `payments` va in timeout, il flusso riprova o compensa senza doppio rimborso. *Mostra: un solo ingresso, dietro la complessità distribuita.*
- **S8 Abuso e controllo.** Cinque casi, ognuno col proprio esito visibile: (a) revoca del token da parte dell'utente: la chiamata successiva è rifiutata; (b) riuso dello stesso JWT di Session (`jti`) rifiutato; (c) `htm`/`htu`/`aud`/`iat` sbagliati rifiutati; (d) tentativo di usare uno scope non concesso; (e) blocco di un client PA specifico dall'amministrazione senza toccare gli altri. *Mostra: l'azienda resta in controllo.*

**Priorità SHOULD**

- **S2 Anonimo utile.** Disponibilità di una taglia in più magazzini via OpenAPI e via MCP (stesso dato, due canali), senza login. Poi `tasks.endpoint`: "pagare con gift card" è un compito escluso con alternativa, e il PA invia un `feedback`. *Mostra: un'integrazione, molti agenti; il negozio dichiara anche cosa NON fa.*
- **S6 Da agente a persona.** Chat con l'assistente della Company, richiesta di passaggio a operatore, `responder` passa da `agent` a `human` nella stessa conversazione, con `state` coerente.
- **S7 Sito.** Join del browser del PA alla Session (codice monouso + cookie). Anonimo vs con `poppy:browser-sign-in`: la pagina "i miei ordini" dà 302 al login oppure l'elenco.

**Priorità COULD**

- **S9 Due PA, stesso utente.** Consensi diversi, viste diverse nel pannello admin, identificativi utente come previsto dalla spec per i due client (verifica nella spec cosa è pairwise e rispetto a cosa; non assumere).

### 6. Pannello di controllo (la parte "da vedere")

Una sola pagina web statica, servita dal PoC, con aggiornamento live (SSE dal servizio `audit`). Layout:

- **Sinistra:** elenco scenari con pulsante "Esegui", stato (da fare, in corso, ok, fallito), reset dell'ambiente.
- **Centro:** diagramma di sequenza che si disegna in tempo reale (Utente, Demo Agent, Gateway, server di login, servizi interni).
- **Destra, ispettore della chiamata selezionata:** richiesta e risposta reali; credenziale usata (Session header, access token, assertion); cosa abilita. I nomi dei campi sono colorati per origine: protocollo Poppy, standard esistente (OAuth, HTTP, MCP), scelto dall'azienda. I valori restano dati finti.
- **Sotto:** audit per servizio, filtrabile per Session.
- **Confronto "senza Poppy"** (modalità opzionale, chiaramente etichettata come stima): stesso reso fatto con integrazione su misura per ogni agente. Mostra solo numeri misurati nel PoC (chiamate, credenziali dell'utente esposte, granularità del consenso). Non fare affermazioni generali di mercato.

In Italia: testi dell'interfaccia in italiano semplice. Il pubblico include chi non conosce OAuth.

### 7. Vincoli tecnici

- **Stack consolidato, nessuna dipendenza senza motivo:** Node 22+ e TypeScript, Fastify, `jose` (JWT/JWK), `oidc-provider` (server di login; verifica che regga il client metadata document come `client_id` e PAR, altrimenti dichiara l'estensione minima necessaria), `@modelcontextprotocol/sdk` per MCP, `zod`, `vitest`, `pino`, docker compose. Se scegli altro, motivalo in `docs/PLAN.md`.
- **Configurazione esternalizzata:** domini, mappa scope→servizi, URL interni, timeout, fault injection in file di configurazione e variabili d'ambiente. Zero valori hardcoded nel codice.
- **Componenti a responsabilità singola e agnostici da vendor:** il gateway parla con servizi e server di login tramite interfacce (porte) sostituibili; il PSP, il corriere e il contact center sono adattatori finti.
- **Chiavi e segreti:** generati all'avvio, mai nel repository, mai nei log. Token e JWT non vanno mai nei log di debug.
- **Dati:** tutti finti, deterministici (seed fisso) per ripetere la demo.
- **Avvio:** `docker compose up` e un comando per eseguire gli scenari (`make demo` o equivalente). Un solo comando per il reset.

### 8. Milestone e definizione di fatto

- **M0** Lettura spec e kit, `docs/PLAN.md`.
- **M1** Un brand: `poppy.json`, protected resource metadata, server di login con metadati. Validatore: `survey` e `check` della milestone corrispondente.
- **M2** API anonime OpenAPI e MCP, `tasks.endpoint` (S1, S2).
- **M3** Login con scope, 401/403 corretti, incrementale (S3, S4).
- **M4** Assistente della Company, eventi, passaggio a persona (S6).
- **M5** Servizi distribuiti, audit, orchestrazione e fault injection (S5, S8).
- **M6** Sito/browser join (S7), secondo brand (S9 se c'è tempo).
- **M7** Pannello di controllo e copione di demo.
- **M8** Validatore del kit su tutte le milestone, `report` salvato, `checklist.md` compilata.

**Fatto significa:** ogni scenario MUST e SHOULD ha un test automatico che passa; il validatore non segnala errori bloccanti; la demo gira da zero con i comandi del README; `docs/PROTOCOL-MAP.md` mappa ogni requisito della spec che hai implementato a file e test.

### 9. Come lavorare

- Non chiedere conferme su scelte reversibili: decidi, e annota ogni assunzione in `docs/DECISIONS.md` (decisione, alternative, motivo).
- Procedi a milestone. A fine di ciascuna esegui i test e il validatore. Mostra solo l'errore rilevante e la conclusione, non i log interi.
- Se un requisito della spec è ambiguo, implementa l'interpretazione più prudente e segnalala in `DECISIONS.md`.
- Fuori ambito: estensione Operations (approvazioni), Mediated Sign-In, pagamenti reali, hardening da produzione. Elencali nel README come limiti noti.
- Non dichiarare che qualcosa funziona senza averlo eseguito.
- README, commenti e messaggi di commit scritti come da un normale team di ingegneria: nessuna menzione a IA, assistenti di coding o strumenti di generazione. "Personal Agent" resta, perché è il nome del ruolo nel protocollo.

### 10. Consegna

- Repository con: `README.md` (avvio in 3 comandi, architettura con diagramma), `docs/PLAN.md`, `docs/DECISIONS.md`, `docs/PROTOCOL-MAP.md`, `docs/DEMO-SCRIPT.md` (copione di 10 minuti: cosa cliccare, cosa dire, cosa deve vedere il pubblico, per scenario), report del validatore.
- Messaggio finale breve: cosa funziona, cosa no, limiti, come lanciare la demo.
