# Aurora Retail Group · Personal Agent Protocol 1.0

Simulazione eseguibile in locale di un ecommerce enterprise distribuito (due brand, un login di gruppo, servizi interni separati) che implementa il lato **Company** del [Personal Agent Protocol 1.0](https://personalagentprotocol.org/docs/1.0/spec). Un Personal Agent di prova ("Demo Agent") e un secondo agente ("Agente B") lavorano per l'utente finta Marta Rossi. Un pannello mostra in tempo reale chi chiama chi, con quale credenziale e con quale esito.

Protocollo reale, dati finti.

## Avvio in 3 comandi

Requisiti: Docker con Compose, Node 22.18 o successivo, `make`, porta 443 libera su localhost. I nomi `*.localhost` risolvono su loopback, senza modificare `/etc/hosts`.

```bash
make up
```
```bash
make demo
```
```bash
open http://localhost:8088
```

- `make up`: genera i segreti locali in `.local/`, scarica il kit del protocollo in `vendor/` con verifica del checksum, avvia lo stack e pubblica la CA locale.
- `make demo`: esegue tutti gli scenari e stampa l'esito di ciascun passo. Per uno solo: `make demo SCENARIO=S5`.
- `http://localhost:8088`: il pannello. Il **diagramma di sequenza** occupa tutta la finestra e si riempie riga per riga: chi parla con chi, con quale credenziale e con quale esito. Clic su una freccia per il dettaglio (spiegazione, richiesta, risposta, credenziali decodificate, chiamate collegate, copia come curl). In basso a destra la **chat**: scrivi come Marta al suo assistente. Nel menu ⚙ agente, negozio, motore e gli **scenari guidati** S1–S9, che popolano lo stesso diagramma.

Altri comandi:

| Comando | Cosa fa |
| --- | --- |
| `make reset` | Riporta dati, Session e consensi allo stato iniziale. Ogni scenario lo fa già da solo. |
| `make test` | Test unitari |
| `make e2e` | Test degli scenari contro lo stack avviato |
| `make validate MILESTONE=all` | Validatore del kit su `aurora-outdoor.localhost`. Con `BRAND=aurora-home.localhost` valida il secondo brand. |
| `make eval-chat` | I 12 casi di riferimento della chat con il modello (costa chiamate API). `CHAT_BRAIN=rules make eval-chat` li esegue a regole, senza rete |
| `make validate-design` | Tutti i controlli, con l'avanzamento rispetto a `plan/design.md` |
| `make down` | Ferma lo stack |

## Chat con l'assistente

La chat usa il modello Anthropic se nel file `.local/secrets.env` (creato da `make up`, mai nel repository) c'è la chiave:

```bash
ANTHROPIC_API_KEY=...
```

Se la chiave non è associata a un workspace, aggiungi anche `ANTHROPIC_WORKSPACE_ID=...`. Poi riavvia gli agenti con `docker compose up -d agents`. Il modello si sceglie in `config/aurora.json` (`chat.model`, predefinito `claude-sonnet-5-5`) o con la variabile `CHAT_MODEL`.

Senza chiave, o scegliendo "Regole" nel menu Motore, la chat usa un motore a regole che capisce circa dieci frasi tipiche: risposte ripetibili, nessuna chiamata esterna. Se il modello va in errore, la chat lo dice, non esegue nulla e propone le regole.

Cosa garantisce il codice, con qualunque motore:
- discovery, controllo del brand, Session JWT, OAuth e token restano nel codice: il modello vede solo nomi di strumenti, parametri e dati di dominio;
- il contenuto del negozio arriva al modello come dato delimitato (`<dati_negozio>`), mai come istruzione;
- un permesso mancante diventa una scheda di consenso che approva Marta sulla pagina di Aurora;
- il reso (irreversibile) parte solo dopo il sì di Marta, su un riepilogo scritto dal codice;
- limiti per messaggio (azioni, tempo) e per sessione (token), da `config/aurora.json`.

Il disegno completo è in [docs/CHAT-AGENT-DESIGN.md](docs/CHAT-AGENT-DESIGN.md).

## Architettura

```mermaid
flowchart LR
  subgraph PA[Personal Agent]
    DA[Demo Agent]
    AB[Agente B]
    MB[Browser di Marta]
  end
  subgraph Edge[Edge TLS · Caddy]
    E((HTTPS))
  end
  DA & AB & MB --> E
  E --> GWO[Poppy Gateway<br/>aurora-outdoor]
  E --> GWH[Poppy Gateway<br/>aurora-home]
  E --> LOGIN[Login di gruppo<br/>oidc-provider]
  GWO & GWH -- contesto firmato<br/>sid · utente · scope --> SVC
  subgraph SVC[Servizi interni]
    CAT[catalog]
    INV[inventory]
    ORD[orders]
    RET[returns]
    PAY[payments · PSP finto]
    LOY[loyalty]
    SHP[shipping · corriere finto]
    CC[contact-center · operatori finti]
  end
  GWO & GWH -. introspezione .-> LOGIN
  GWO & GWH & SVC & LOGIN --> AUD[audit]
  AUD --> PANEL[Pannello :8088]
```

- **Edge**: termina TLS con la CA interna di Caddy e instrada per host. Ogni URL del protocollo è HTTPS (§3). La CA è fidata solo dai processi Node, non dal sistema.
- **Login di gruppo** (`login.aurora-group.localhost`): un solo issuer per i due brand, che sono quindi una sola Company (§3.2).
  - Riconosce i Personal Agent dal loro client metadata document, senza registrazione (§4.1).
  - Direct Sign-In con PKCE, PAR e `prompt=consent` (§4.2).
  - Gestisce refresh e revoca, la pagina "App collegate" per l'utente e una blocklist amministrativa per `client_id`.
- **Poppy Gateway**: unico punto esposto per brand. Serve:
  - `poppy.json` e i metadati della risorsa;
  - le API (OpenAPI 3.1 e MCP);
  - le conversazioni con l'assistente della Company;
  - l'endpoint `tasks` e l'endpoint `feedback`;
  - il join del browser e il sito.
  
  Verifica il Session header (§5.3) e i token tramite introspezione, applica gli scope e coordina i servizi interni.
- **Servizi interni**: processi separati, ciascuno con i propri dati finti. Ognuno ricontrolla firma del contesto e scope (zero trust). Nessun Session JWT o token esce dal gateway.
- **audit**: raccoglie eventi strutturati da tutti i componenti (sid, PA, scope, esito, servizio) e li trasmette al pannello.
- **agents**: Demo Agent, Agente B, il browser simulato di Marta e il runner degli scenari. L'API di controllo è esposta solo su `127.0.0.1`.

Tutta la configurazione è in `config/aurora.json` e nelle variabili d'ambiente: domini, scope, URL interni, timeout, fault injection, durate. I dati iniziali sono in `data/seed/`. Chiavi e segreti sono generati all'avvio e non sono mai nel repository.

## Scenari

| | Scenario | Priorità |
| --- | --- | --- |
| S1 | Fiducia e discovery: un imitatore viene rifiutato | MUST |
| S2 | Anonimo utile: stesso dato via OpenAPI e MCP, compito escluso, feedback | SHOULD |
| S3 | Rifiuto guidato: 401 con lo scope, evento `authorization` in chat | MUST |
| S4 | Consenso minimo e incrementale | MUST |
| S5 | Reso orchestrato su sei servizi, idempotenza, timeout dei pagamenti | MUST |
| S6 | Da agente a persona | SHOULD |
| S7 | Sito: join del browser del PA | SHOULD |
| S8 | Abuso e controllo: cinque casi | MUST |
| S9 | Due PA, stesso utente | COULD |

Il copione per la presentazione è in [docs/DEMO-SCRIPT.md](docs/DEMO-SCRIPT.md).

## Documenti

- [docs/PLAN.md](docs/PLAN.md): piano e scelte tecniche.
- [docs/DECISIONS.md](docs/DECISIONS.md): decisioni, alternative e interpretazioni della spec.
- [docs/PROTOCOL-MAP.md](docs/PROTOCOL-MAP.md): ogni requisito implementato, con il codice e il test che lo coprono.
- [docs/VALIDATOR-REPORT.md](docs/VALIDATOR-REPORT.md) e [docs/checklist.md](docs/checklist.md): esito del validatore e checklist del kit.
- `plan/`: survey, design e feedback nel formato del kit.

## Limiti noti

- Fuori ambito:
  - estensione Operations (approvazioni), Mediated Sign-In e Device Sign-In;
  - DPoP;
  - firme operatore (Web Bot Auth);
  - pagamenti reali, hardening da produzione e persistenza: tutti gli stati sono in memoria.
- Il Company Agent è a regole, non un modello. È dietro un'interfaccia sostituibile.
- I browser (quello di Marta e quello del PA) sono simulati con un client HTTP con cookie, non con un browser headless.
- Le conversazioni non offrono lo streaming SSE (§8.6 lo lascia facoltativo): le letture rispondono in JSON con `wait`.
- I due Personal Agent girano nello stesso processo, con host, chiavi e `client_id` distinti.
- I servizi accettano indirizzi privati solo per gli host `*.localhost`, abilitati in configurazione.
