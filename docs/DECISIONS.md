# Decisioni

Formato: decisione — alternative — motivo. Sezione della spec 1.0 tra parentesi quando pertinente.

## Prese dal committente

| # | Decisione | Alternative | Motivo |
| --- | --- | --- | --- |
| D1 | Due brand `aurora-outdoor.localhost`, `aurora-home.localhost`, un solo issuer | Un brand; issuer per brand | Stesso issuer = una sola Company (§3.2): stessi User ID, Session e refresh token su entrambi i domini. Mostra il caso enterprise multi-dominio |
| D2 | Confronto "senza Poppy" come modalità opzionale, etichettata stima, solo numeri misurati | Nessun confronto; stime di mercato | Utile al pubblico senza affermazioni non verificabili |

## Architettura e stack

| # | Decisione | Alternative | Motivo |
| --- | --- | --- | --- |
| D3 | Issuer `https://login.aurora-group.localhost` | Issuer sotto un brand | Neutro rispetto ai brand; `protected_resources` elenca entrambi (§3.2) |
| D4 | oidc-provider 9.x con `clientIdMetadataDocument`, PAR, resource indicators, introspection, revocation, device flow | AS scritto a mano | Riuso di uno standard consolidato. Estensioni minime: hook `aud` = issuer esatto (§4.1), `issueRefreshToken` sempre (§4.4), pre-check `invalid_scope` (§4.7), blocklist `client_id` |
| D5 | Edge Caddy con `tls internal`; root CA esportata in `./.local/ca` e passata ai processi Node con `NODE_EXTRA_CA_CERTS` | mkcert (installa CA nel sistema); TLS in Node con certificati generati | Nessuna modifica al trust del sistema, nessun tool da installare. HTTPS obbligatorio (§3) |
| D6 | Fetch verso indirizzi loopback/privati consentito solo per host in `ALLOW_PRIVATE_HOSTS` (default `*.localhost`) | Disabilitare il controllo | §3 lo consente solo se "configured to on purpose"; resta esplicito in config |
| D7 | Token di accesso opachi + introspezione al gateway (cache ≤ 5 s) | JWT access token | Revoca visibile alla chiamata successiva (S8a); `client_id` disponibile per il check `ath` (§5.3) |
| D8 | Token di default con audience di gruppo (stesso per i due brand); MCP solo con token emesso per il suo `url` | Token per brand | §4.5: un token vale per tutti i servizi della Company salvo PRM con `resource` diverso; MCP lo richiede (§7) |
| D9 | Contesto interno: gateway firma JWT di servizio (ES256, chiave generata all'avvio, JWKS interno) con `sid`, account, `client_id`, scope; ogni servizio verifica firma e scope | mTLS; header in chiaro | Zero trust tra gateway e servizi con dipendenze già presenti (`jose`) |
| D10 | Company Agent deterministico a regole dietro porta `AgentEngine` | LLM | Demo ripetibile, nessun servizio esterno né chiavi; sostituibile |
| D11 | TypeScript eseguito da Node 24 (type stripping); `tsc --noEmit` come check | Build con tsc/esbuild | Nessun build step |
| D12 | Store in memoria con seed fisso; `make reset` chiama `/__reset` interni e svuota le Session | DB | Demo deterministica e veloce |
| D13 | Pannello su `http://localhost:8088` (non è un URL di protocollo) | Dietro Caddy in HTTPS | Il browser dell'utente non si fida della CA interna; nessuna modifica al sistema |
| D14 | Kit in `vendor/` ignorato da git; `scripts/fetch-kit.sh` lo scarica e verifica SHA-256 `bf61ff96…08a4` | Commit del kit | Nessun materiale di terzi nel repo, riproducibile |

| D15 | Metadati RFC 8414 serviti riscrivendo `/.well-known/oauth-authorization-server` sul documento di discovery di oidc-provider; `openid` tolto da `scopes_supported` | Documento scritto a mano | La libreria serve solo il percorso OIDC e aggiunge sempre `openid`, che i PA non usano (§3.2, §4.7) |
| D16 | DPoP disattivato nel login | Lasciarlo attivo | Se pubblicizzato, un PA potrebbe legare i token a DPoP e il gateway non verifica le prove (fuori ambito) |
| D17 | Endpoint `GET /api/v1/session` (stato della Session corrente) usato come `--probe` del validatore in M1 | Anticipare le conversazioni | Usa claim di Session, quindi verifica sempre; nessuna interfaccia elencata prima che funzioni |
| D18 | Gateway del brand home avviato già in M1 (solo discovery) | Attendere M6 | Il login elenca entrambi i domini in `protected_resources`; il validatore controlla la coerenza tra domini (§3.2) |
| D19 | Segreti locali (`GATEWAY_CLIENT_SECRET`, password demo di Marta) generati da `scripts/init-secrets.sh` in `.local/secrets.env` | Valori fissi nel repo | Nessun segreto nel repository |
| D20 | Rate limit dopo la verifica della Session, per `client_id`; headers `RateLimit` (draft) non inviati | Limite per IP prima della verifica | Il `client_id` è affidabile solo dopo la verifica; limite noto |

| D21 | Servizi interni su porta HTTP interna, raggiungibili solo dalla rete compose; il JWKS del contesto interno è su una porta del gateway non instradata dall'edge | Esporli dietro Caddy | Unico punto esposto è il gateway (brief §4) |
| D22 | Server MCP stateless (Streamable HTTP, risposte JSON), un `McpServer` per richiesta legato al contesto verificato | Sessioni MCP con `Mcp-Session-Id` | La Session Poppy è indipendente dal ciclo di vita MCP (§7); nessuno stato da condividere |
| D23 | MCP senza Session header e senza token: 401 `Bearer resource_metadata=…`; con token per la sua risorsa: solo OAuth, nessuna Session | Rifiutare con `invalid_session` | §7 "Other MCP clients" e pattern MCP B del kit |
| D24 | Client MCP del Demo Agent scritto a mano (JSON-RPC su POST) | Client dell'SDK | Ogni chiamata HTTP è firmata con un Session JWT nuovo e compare nella traccia del pannello |
| D25 | Demo Agent e Agente B nello stesso processo `agents`, con host, chiavi e `client_id` distinti; API di controllo solo su `127.0.0.1:8088` | Due container | Semplicità; restano due PA indipendenti per il gateway |
| D26 | Imitatori S1 serviti da un processo dedicato su due host: copia identica di `poppy.json` e documento proprio che dichiara l'issuer di Aurora | File statici | Mostra entrambi i controlli del §3 (dominio e `protected_resources`); generati da config |
| D27 | Nessun `skill_index` nella risposta tasks | Pubblicare una skill | Opzionale (§9.4); fuori dagli scenari |

| D28 | Pagine di login e consenso proprie del server di login; consenso con caselle per ogni scope, avviso "continua solo se hai appena chiesto tu" | Consenso tutto-o-niente | §4.7 (mai più del richiesto, almeno uno), §10.8 e guide sul consenso |
| D29 | Un nuovo grant per ogni accesso (`loadExistingGrant` usa solo il grant dell'interazione) | Riusare il grant esistente | Revocare il refresh token sostituito non deve revocare il nuovo (§4.7) |
| D30 | Un accesso senza `resource` registra tutte le risorse offerte (audience di gruppo + MCP); senza `resource` al token endpoint si ottiene il token di gruppo | Solo audience di default | §4.5: il refresh deve poter ottenere un token per ogni risorsa |
| D31 | Scope assenti o sconosciuti rifiutati con `invalid_scope` prima della libreria (PAR e `/auth`) | Lasciare il comportamento della libreria | oidc-provider ignora in silenzio gli scope sconosciuti; §4.7 richiede il rifiuto |
| D32 | Il reso via API richiede `orders:read` e `returns:create` | Solo `returns:create` | L'orchestrazione legge l'ordine; i servizi ricontrollano lo scope dell'utente (zero trust) |
| D33 | Orchestrazione del reso nel gateway; ogni passo con una chiave di idempotenza derivata da quella della richiesta; rimborso ritentato su timeout; se il rimborso non è confermato il reso resta `refund_pending` (risposta 202, non memorizzata) | Saga con coordinatore separato | Un solo ingresso per il PA; nessun doppio rimborso anche ritentando |
| D34 | Fault injection del PSP: la risposta arriva dopo il timeout del gateway, ma il rimborso è registrato (risposta persa) | Errore immediato | È il caso che rischia il doppio rimborso |
| D35 | Company Agent: autorizzazione chiesta con evento `authorization` anche quando la richiesta ha un token con scope insufficienti | Errore HTTP | §8.11: l'evento è lo stesso con o senza token |
| D36 | Operatori finti del contact-center: un operatore entra dopo un ritardo configurabile; risposte di testo fisse | Coda reale | Simulazione deterministica |
| D37 | Join del browser: cookie `__Host-poppy_join` (SameSite=Strict, 60 s) e cookie di Session `__Host-aurora_session`; il cookie agisce per l'account solo finché il token autorizzato è attivo (introspezione) | Cookie indipendente dal token | §6: smette di agire per l'account dopo sign-out o disconnessione; durata ≤ token |
| D38 | La pagina "i miei ordini" senza accesso risponde 302 a `/accedi`; con accesso ma senza `orders:read` mostra un errore che nomina lo scope | Sempre 403 | Brief S7 e §6 (errore visibile con lo scope mancante) |
| D39 | Blocklist dei PA gestita dal login (API amministrativa interna); i gateway la leggono con cache di 1 s | Config statica | S8e: blocco a caldo di un solo `client_id` (§4.1: `invalid_client` / `invalid_session`) |
| D40 | Ogni scenario parte da un reset completo (servizi, Session, consensi, identità dei PA) | Stato condiviso | Demo ripetibile in qualsiasi ordine |
| D41 | Pannello statico senza framework servito dal processo `agents`; diagramma da chiamate del PA (runner) + eventi del gateway verso i servizi (audit) | SPA con framework | Nessuna dipendenza, un solo endpoint SSE |
| D42 | Confronto "senza Poppy": solo valori derivati dalla traccia di S5 (chiamate interne, servizi, password vista, scope) con etichetta "stima" | Numeri di mercato | Vincolo del brief |
| D43 | Servizi interni scritti da un collaboratore su contratti definiti qui; revisionati a campione e coperti da test | — | Parallelizzazione |
| D44 | (Superata da D58) Teatro: seconda vista degli stessi eventi come personaggi; frasi, cast ed etichette in `src/panel/theater-script.json`, logica pura in `theater-core.js` | Testi nel codice | Pubblico non tecnico; frasi modificabili senza toccare la logica |
| D45 | Gli eventi audit del gateway portano come `requestId` il `jti` del Session JWT (anche, non verificato, sui rifiuti) | Correlazione per orario | Gli orologi dei container differiscono di pochi ms; il `jti` lega ogni chiamata interna alla richiesta del PA |
| D46 | Chat: un solo agente con ciclo breve di strumenti, secondo `docs/CHAT-AGENT-DESIGN.md`; porta `AgentBrain` con `AnthropicBrain` e `RulesBrain` | Multi-agente, routing fisso | Percorsi variabili ma pochi passi; il motore a regole resta per demo ripetibili e test |
| D47 | `AnthropicBrain` con `fetch` sulla Messages API, senza `@anthropic-ai/sdk` | SDK ufficiale | Un solo endpoint; nessuna nuova dipendenza; il corpo della richiesta è visibile e testato (nessuna credenziale in uscita). Lo SDK resta un'opzione se servono streaming o batch |
| D48 | Modello da `config/aurora.json` (`chat.model`, default `claude-sonnet-5-5`), sovrascrivibile con `CHAT_MODEL`; chiave solo da `ANTHROPIC_API_KEY`, workspace da `ANTHROPIC_WORKSPACE_ID` se la chiave lo richiede | Chiave in config | La chiave non compare in config, log, audit o pannello |
| D49 | Consenso: per gli strumenti di lettura il PA chiede al negozio e trasforma 401/403 con `scope` in una scheda per Marta; per `avvia_reso` (irreversibile) il codice controlla gli scope prima e chiede sempre la conferma con un testo scritto dal codice | Chiedere sempre prima | La guida al rifiuto (S3) resta visibile nel Teatro; l'azione irreversibile non parte mai prima del sì di Marta |
| D50 | Punti fedeltà via MCP con token dedicato alla risorsa (§4.5), il resto via OpenAPI | Tutto OpenAPI | Mostra i due canali; segue il design |
| D51 | Un nuovo messaggio mentre una scheda è aperta annulla l'azione in pausa | Coda di richieste | Interpretazione prudente: senza risposta di Marta non si agisce |
| D52 | Prodotto `Borraccia Fonte` nel catalogo con un'istruzione malevola nella descrizione | Solo test unitari | Prova dal vivo che il contenuto del negozio è un dato (LLM01) |
| D53 | Le variabili di `.local/secrets.env` arrivano a tutti i container (`env_file` comune), quindi anche `ANTHROPIC_API_KEY` | `env_file` separato per `agents` | Invariato per non toccare la configurazione dell'utente; da separare prima di un uso non locale |
| D54 | La chat è una seconda vista della timeline del diagramma di sequenza (era il Teatro, vedi D58): stessa sequenza di battute e stessa mappa frasi; il ritmo lo dà il lettore del Teatro (`advancePlayer`), la risposta finale aspetta la sua battuta (`createChatPacer`), con "Istantaneo" e una riserva se la battuta non arriva | Due rendering indipendenti | Una sola fonte di testo e di ordine; pausa e passo valgono per entrambi |
| D55 | Ogni turno della chat ha un id; il servizio emette la riga di Marta e una riga finale tipizzata (risposta, consenso, conferma, errore) | Dedurre il turno dai tempi | Associazione esatta tra risposta HTTP e battuta finale |
| D56 | Tre categorie per ogni partecipante, uguali in diagramma, chat e ispettore: Persona (cerchio, arancio), Agente AI (quadrato arrotondato, viola, "di Marta" o "del negozio"), Sistema (quadrato, grigio-blu). Palco in tre zone; il tipo di freccia (protocollo Poppy, servizio interno, chat) si calcola dalle zone del cast. I sistemi "registrano", non "pensano" | Personaggi umanizzati (portiere, ufficio) | Il pubblico deve distinguere persone, agenti AI e piattaforme; la categoria sta nel file del cast, non nel codice |
| D57 | Limiti per turno contro i loop, nel codice e uguali per i due motori: chiamate al modello (8), tentativi di strumento comprese le chiamate non valide e le pause (6), errori consecutivi (2), azione ripetuta (2ª volta risposta dalla memoria, 3ª volta stop), tempo dell'agente per turno (60 s); scope negati bloccati fino al messaggio successivo di Marta; ogni arresto con `stop_reason` in audit e in chat/Teatro | Limitare solo le esecuzioni riuscite; divieto solo nel prompt | Un modello che ripete un errore o un'azione girava fino al budget di token; il divieto nel prompt non è un controllo. Il tempo di attesa della scheda è escluso, così Marta che legge con calma non fa scadere il turno |
| D58 | Un solo diagramma di sequenza, accanto alla chat, sostituisce il Teatro e la vista "Chi chiama chi". Chat e scenari S1–S9 lo popolano riga per riga con la stessa timeline (correlazione per `jti`, D45) e lo stesso ritmo. Colonne: Marta, AI agente di Marta (quello scelto in chat), gateway del brand scelto, Login Aurora, Assistente Aurora, Operatore, Servizi interni raggruppati; un clic espande i servizi coinvolti in colonne singole. Agente, gateway e imitatore non scelti compaiono solo quando partecipano. Freccia continua viola = Poppy, tratteggiata grigia = servizio interno; colonne e frasi in `src/panel/sequence-script.json` | Due viste (personaggi e diagramma tecnico); una colonna per servizio sempre visibile | Una sola fonte per pubblico e tecnici; sette colonne restano leggibili accanto alla chat, il dettaglio dei servizi è a un clic |
| D59 | Pannello come app di presentazione: diagramma a tutta finestra, barra sottile (riproduzione, Ricomincia, ⚙ con agente, negozio, motore, Istantaneo e scenari S1–S9, "?" con la legenda), chat in una card in basso a destra riducibile al solo campo di testo. Tolti ispettore laterale, mini-passi in chat, sezione audit, confronto "senza Poppy" e testi introduttivi | Più viste affiancate | Il diagramma è il prodotto; un solo livello di dettaglio per volta |
| D60 | Dettaglio di un'interazione in una modale con schede (Spiegazione, Richiesta, Risposta, Credenziali, Collegate). Spiegazioni e link alla spec o agli RFC in `src/panel/explanations.json`. Legge solo la traccia già registrata. La traccia registra gli header della richiesta e decodifica Session JWT, delega e client assertion con la firma oscurata; token, codici, verifier PKCE, password e cookie diventano "[oscurato · tipo · N caratteri]", anche negli URL e in `Location`. "Copia come curl" mette segnaposto al posto dei segreti | Mostrare solo "presente"; rifare la chiamata | Leggibile per chi non conosce OAuth, senza mai esporre un valore riutilizzabile; test dedicato in `test/agent/trace-redaction.test.ts` |
| D61 | Ogni turno finisce in tempo limitato: la durata di un passo dipende dalla lunghezza del turno (budget circa 6 s a 1×, minimo 150 ms per passo, `pace` nello script); discovery e chiamate interne restano righe proprie (raggruppamento opzionale con `groupRows`, spento di default); "Salta alla fine" e recupero automatico con più di un turno arretrato o al ritorno sulla scheda; dopo 5 s una risposta in attesa accelera il diagramma, poi lo porta in fondo; se la riga finale non arriva, la risposta compare comunque. Lo stato (modello al lavoro, pausa, risposta richiesta, passo n di m) è sempre scritto nella barra | Ritmo fisso per passo | Un reso completo durava 45–75 s e la chat sembrava bloccata; ora il diagramma del reso dura circa 11 s a 1× |

## Interpretazioni della spec

| # | Decisione | Alternative | Motivo |
| --- | --- | --- | --- |
| I1 | Idempotenza S5: in conversazione con l'`id` di richiesta (§8.3, `request_id_conflict` 409); sull'API OpenAPI con header `Idempotency-Key` (draft citato in §11) e codici del draft | `request_id_conflict` anche su OpenAPI | `request_id_conflict` è definito solo per le conversazioni; non inventare errori |
| I2 | L'utente Marta nei test è un simulatore separato dal PA che compila login e consenso | Il PA compila la pagina | §5.4: il PA usa Direct Sign-In solo se l'utente accede da sé |
| I3 | Il browser del PA in S7 è un client HTTP con cookie jar controllato dal PA | Browser headless (Playwright) | Nessuna dipendenza pesante; rispetta i passi 1–4 del §6. Limite noto |
| I4 | `web.unscoped` = false: il sito applica gli scope del cookie | Sito con accesso pieno | Più prudente; `poppy:browser-sign-in` non estende l'accesso (§6) |
| I5 | Pairwise (S9): lo User ID è assegnato dal PA (§5.1), quindi differisce tra Demo Agent e Agente B; l'account lo dà il token. Il `sub` dei token resta l'id account | Subject pairwise OIDC per client | La spec non lo richiede; non assumere |
| I6 | Replay `jti` del Session JWT rifiutato (finestra `iat` 60 s, cache condivisa per gateway) | Nessun controllo | Consentito (§5.3), richiesto da S8b |
| I8 | Una conversazione avviata con token usa subito quell'account; una richiesta senza token su una conversazione che ha usato l'account riceve 401 con `scope="orders:read"` | Altro scope nella challenge | §8.2 e §8.11 non dicono quale scope indicare nella challenge |
| I9 | Gli ID degli eventi includono l'ID della conversazione, così un cursore di un'altra conversazione è `invalid_cursor` | Contatore per conversazione | §8.13 |
| I10 | `Idempotency-Key` sull'API: corpo diverso → 422 `idempotency_key_reused`, richiesta in corso → 409, chiave mancante → 400 | — | Draft IETF citato in §11 |
| I7 | `scope_hints`: `orders:read` none/true; `returns:create` irreversible/true; `addresses:write` reversible/true; `loyalty:read` none/true | — | Valori ammessi §4.7 |

## Fuori ambito (limiti noti)

Estensione Operations, Mediated Sign-In, DPoP (opzionale per la Company, §4.5), firme operatore Web Bot Auth (SHOULD lato PA), pagamenti reali, hardening da produzione, persistenza.
