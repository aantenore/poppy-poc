# Aurora Retail Group · Personal Agent Protocol 1.0

Simulazione eseguibile in locale di un ecommerce enterprise distribuito (un brand, un login, servizi interni separati) che implementa il lato **Company** del [Personal Agent Protocol 1.0](https://personalagentprotocol.org/docs/1.0/spec). Un Personal Agent di prova ("Demo Agent") lavora per l'utente finta Marta Rossi. Un pannello mostra in tempo reale chi chiama chi, con quale credenziale e con quale esito.

Protocollo reale, dati finti.

## Avvio in 3 comandi

Requisiti: Docker con Compose, Node 22.18 o successivo, `make`, porta 443 libera su localhost. I nomi `*.localhost` risolvono su loopback, senza modificare `/etc/hosts`.

```bash
make up
```
```bash
open http://localhost:8088
```

- `make up`: genera i segreti locali in `.local/`, scarica il kit del protocollo in `vendor/` con verifica del checksum, avvia lo stack e pubblica la CA locale.
- `http://localhost:8088`: il pannello. Il **diagramma di sequenza** occupa tutta la finestra e si riempie riga per riga: chi parla con chi, con quale credenziale e con quale esito. Clic su una freccia per il dettaglio (spiegazione, richiesta, risposta, credenziali decodificate, chiamate collegate, copia come curl). In basso la **chat**, a tutta larghezza (l'altezza si regola trascinando il bordo): scrivi come Marta al suo assistente. Le risposte su prodotti, carrello e ordini hanno card con foto e pulsanti (taglia, "Aggiungi al carrello", "Procedi al checkout", "Rendi"); un pulsante scrive la frase in chat, come se Marta la digitasse. Nel menu ⚙ il motore (modello o regole), la vista del diagramma (Compatta, predefinita, o Completa) e la modalità Istantaneo. Una fascia numerata apre ogni fase del flusso (scoperta, sessione ospite, accesso, consenso, azioni con il permesso) e la barra in alto mostra quella sullo schermo.

Altri comandi:

| Comando | Cosa fa |
| --- | --- |
| `make reset` | Riporta dati, Session e consensi allo stato iniziale. |
| `make test` | Test unitari |
| `make e2e` | Test dei quattro percorsi della chat contro lo stack avviato |
| `make validate MILESTONE=all` | Validatore del kit su `aurora-outdoor.localhost` |
| `make eval-chat` | I casi di riferimento della chat con il modello (costa chiamate API). `CHAT_BRAIN=rules make eval-chat` li esegue a regole, senza rete |
| `make validate-design` | Tutti i controlli, con l'avanzamento rispetto a `plan/design.md` |
| `make down` | Ferma lo stack |

## Chat con l'assistente

La demo ha quattro percorsi, tutti guidati dalla chat con l'assistente di Marta:
1. **Catalogo**: cerca prodotti e controlla la disponibilità, senza login.
2. **Carrello e acquisto**: aggiunge al carrello e lo mostra, senza login (il carrello è della Session). Il checkout (`orders:create`, irreversibile) chiede il consenso di Marta, mostra un riepilogo scritto dal codice e parte solo dopo il suo sì: addebito simulato, nuovo ordine, carrello svuotato.
3. **Storico ordini**: elenco e dettaglio, con `orders:read`.
4. **Reso**: `returns:create` e conferma di Marta; il gateway coordina ordini, resi, pagamenti (rimborso, con nuovo tentativo sulla stessa chiave se il pagamento non risponde), magazzino e corriere (etichetta).

Qualsiasi altra richiesta riceve la risposta fissa "Posso aiutarti con catalogo, carrello e acquisto, ordini e resi."

La chat usa il modello Anthropic se nel file `.local/secrets.env` (creato da `make up`, mai nel repository) c'è la chiave:

```bash
ANTHROPIC_API_KEY=...
```

Se la chiave non è associata a un workspace, aggiungi anche `ANTHROPIC_WORKSPACE_ID=...`. Poi riavvia gli agenti con `docker compose up -d agents`. Il modello si sceglie in `config/aurora.json` (`chat.model`, predefinito `claude-sonnet-5-5`) o con la variabile `CHAT_MODEL`.

Senza chiave, o scegliendo "Regole" nel menu Motore, la chat usa un motore a regole che capisce le frasi tipiche dei quattro percorsi: risposte ripetibili, nessuna chiamata esterna. Se il modello va in errore, la chat lo dice, non esegue nulla e propone le regole.

Cosa garantisce il codice, con qualunque motore:
- discovery, controllo del brand, Session JWT, OAuth e token restano nel codice: il modello vede solo nomi di strumenti, parametri e dati di dominio;
- il contenuto del negozio arriva al modello come dato delimitato (`<dati_negozio>`), mai come istruzione;
- un permesso mancante diventa una scheda di consenso: "Accedi su Aurora" apre la pagina di login del negozio simulata nel pannello (utente già scritto, password inserita dal server, permessi da spuntare); con "Autorizza" il server fa PAR, login e consenso veri sul login di Aurora;
- checkout e reso (irreversibili) partono solo dopo il sì di Marta, su un riepilogo scritto dal codice;
- limiti per messaggio (azioni, tempo) e per sessione (token), da `config/aurora.json`.

Il disegno completo è in [docs/CHAT-AGENT-DESIGN.md](docs/CHAT-AGENT-DESIGN.md).

## Architettura

```mermaid
flowchart LR
  subgraph PA[Personal Agent]
    DA[Demo Agent]
  end
  subgraph Edge[Edge TLS · Caddy]
    E((HTTPS))
  end
  DA --> E
  E --> GWO[Poppy Gateway<br/>aurora-outdoor]
  E --> LOGIN[Login Aurora<br/>oidc-provider]
  GWO -- contesto firmato<br/>sid · utente · scope --> SVC
  subgraph SVC[Servizi interni]
    CAT[catalog]
    INV[inventory]
    ORD[orders]
    RET[returns]
    PAY[payments · PSP finto]
    SHP[shipping · corriere finto]
  end
  GWO -. introspezione .-> LOGIN
  GWO & SVC & LOGIN --> AUD[audit]
  AUD --> PANEL[Pannello :8088]
```

- **Edge**: termina TLS con la CA interna di Caddy e instrada per host. Ogni URL del protocollo è HTTPS (§3). La CA è fidata solo dai processi Node, non dal sistema.
- **Login Aurora** (`login.aurora-group.localhost`): l'issuer della Company (§3.2).
  - Riconosce i Personal Agent dal loro client metadata document, senza registrazione (§4.1).
  - Direct Sign-In con PKCE, PAR e `prompt=consent` (§4.2).
  - Gestisce refresh e revoca.
- **Poppy Gateway**: unico punto esposto. Serve:
  - `poppy.json` e i metadati della risorsa;
  - le API (OpenAPI 3.1): catalogo e disponibilità, carrello e checkout, ordini, resi.
  
  Verifica il Session header (§5.3) e i token tramite introspezione, applica gli scope e coordina i servizi interni.
- **Servizi interni**: processi separati, ciascuno con i propri dati finti. Ognuno ricontrolla firma del contesto e scope (zero trust). Nessun Session JWT o token esce dal gateway.
- **audit**: raccoglie eventi strutturati da tutti i componenti (sid, PA, scope, esito, servizio) e li trasmette al pannello.
- **agents**: il Demo Agent e la chat di Marta. L'API di controllo è esposta solo su `127.0.0.1`.

Tutta la configurazione è in `config/aurora.json` e nelle variabili d'ambiente: domini, scope, URL interni, timeout, durate. I dati iniziali sono in `data/seed/`. Chiavi e segreti sono generati all'avvio e non sono mai nel repository.

## Percorsi della demo

| | Percorso | Permesso |
| --- | --- | --- |
| 1 | Catalogo e disponibilità | nessuno (solo Session) |
| 2 | Carrello (anonimo) e checkout | `orders:create`, con conferma |
| 3 | Storico ordini | `orders:read` |
| 4 | Reso orchestrato su sei servizi | `returns:create`, con conferma |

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
- La demo si limita ai quattro percorsi: tutto il resto (altri canali, altri brand, funzioni di amministrazione) è stato tolto (D63). `poppy.json` elenca solo l'API OpenAPI e `web: {}`.
- Gli scope sono tre: `orders:read`, `orders:create`, `returns:create`.
- I servizi accettano indirizzi privati solo per gli host `*.localhost`, abilitati in configurazione.
