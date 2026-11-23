# Copione della demo (10 minuti)

Preparazione: `make up`, poi apri `http://localhost:8088` a schermo intero. Ogni pulsante "Esegui" riparte da dati puliti. Il pannello ha quattro zone:

- a sinistra gli scenari;
- al centro il diagramma "Chi chiama chi";
- a destra l'ispettore della chiamata selezionata;
- sotto l'audit.

I nomi dei campi sono colorati per origine: viola Poppy, blu standard (OAuth, HTTP, MCP), arancio scelto da Aurora.

| Tempo | Scenario | Cosa cliccare | Cosa dire | Cosa deve vedere il pubblico |
| --- | --- | --- | --- | --- |
| 0:00 | Introduzione | Nulla | "Marta usa un assistente personale. Aurora ha due negozi online e tanti sistemi dietro. Vediamo cosa può fare l'assistente senza integrazioni su misura, con quali permessi, e come Aurora resta in controllo." | Il pannello vuoto e la legenda dei colori |
| 0:45 | **S1** Fiducia | Esegui S1. Clicca la prima freccia, poi quella del server di login. | "L'assistente legge un file pubblico, `poppy.json`. Non basta: controlla che il dominio sia quello che ha servito il file e che il login di Aurora confermi quel dominio. Il sito copia e il finto sito di saldi vengono rifiutati." | Tre passi verdi; nell'ispettore `organization.domain` e `protected_resources` |
| 1:45 | **S2** Anonimo utile | Esegui S2. Clicca la chiamata `availability` e la `POST /mcp`. | "Senza login, l'assistente chiede se la giacca in taglia M c'è. Lo chiede via API e via MCP: stesso dato. Ogni richiesta porta un Session header firmato: il negozio sa quale assistente e quale utente pseudonimo, non chi è Marta. Il negozio dichiara anche cosa non fa: le gift card." | Stessa disponibilità sui due canali; `excluded_tasks` nella risposta; feedback 202 |
| 3:00 | **S3** Rifiuto guidato | Esegui S3. Clicca la risposta 401. | "Senza accesso, gli ordini rispondono 401 e dicono esattamente cosa serve: `orders:read`. In chat l'assistente di Aurora fa lo stesso con un evento `authorization`. Dopo il login, la stessa conversazione continua." | `WWW-Authenticate: Bearer scope="orders:read"`; evento `authorization` |
| 4:00 | **S4** Consenso | Esegui S4. Clicca le frecce di Marta verso il login, poi il 403. | "La password la scrive Marta, sulla pagina di Aurora: l'assistente non la vede mai. Marta concede solo la lettura degli ordini. Il reso viene rifiutato: il consenso lo dà l'utente, non l'agente. Nuovo login con tutti gli scope necessari, e il reso passa. Per il server MCP l'assistente usa un token dedicato." | Pagina di consenso; 403 `insufficient_scope`; poi 201; token MCP separato |
| 5:30 | **S5** Reso distribuito | Attiva "Confronto senza Poppy". Esegui S5. Filtra l'audit per sid. | "Una sola richiesta: 'rendi la giacca dell'ordine #1042'. Dietro, il gateway coordina ordini, resi, pagamenti, magazzino, punti e corriere, con lo stesso sid ovunque. Il PSP va in timeout: si riprova con la stessa chiave, e il rimborso resta uno. Stessa chiave con un corpo diverso: rifiutata." | Frecce tratteggiate verso sei servizi; `tentativi di rimborso: 2`, `rimborsi: 1`; 422 e `request_id_conflict`; tabella del confronto etichettata come stima |
| 7:00 | **S6** Da agente a persona | Esegui S6. Clicca gli eventi di stato. | "Marta vuole parlare con una persona. Stessa conversazione: `handoff` va in pending e poi `responder` diventa `human`. Ogni messaggio dice se l'ha scritto una persona o un'AI." | `pending/agent → none/human`; autore Giulia `human` |
| 7:45 | **S7** Sito | Esegui S7 | "L'assistente usa anche il sito, con il suo browser. Il browser si unisce alla Session con un codice monouso e un cookie. Senza permesso di accesso al sito, 'i miei ordini' rimanda al login; con `poppy:browser-sign-in` mostra l'elenco. Il token non passa mai dal browser." | 302 e poi 200 con gli ordini; nessun token nelle richieste del browser |
| 8:30 | **S8** Controllo | Esegui S8. Scorri i cinque passi. | "Aurora resta in controllo. Marta scollega l'assistente e la chiamata successiva è rifiutata. Un JWT riusato è rifiutato. Metodo, URL, destinatario o orario sbagliati: rifiutati. Uno scope non concesso: rifiutato. L'amministrazione blocca l'Agente B e il Demo Agent continua a funzionare." | Cinque esiti (a)–(e) verdi; nell'audit `admin.block` e `session.rejected` |
| 9:30 | **S9** Due agenti (facoltativo) | Esegui S9 | "Due assistenti per la stessa Marta: consensi diversi e identificativi diversi. Lo stesso assistente ha lo stesso identificativo sui due brand, perché è un solo gruppo con un solo login." | Vista amministrativa dei consensi per PA |
| 10:00 | Chiusura | Nulla | "Un'integrazione, molti agenti. Permessi scelti da Marta, rifiuti che spiegano cosa manca, e un'azienda che può revocare, bloccare e tracciare ogni chiamata." | |

Se qualcosa va storto: "Reset ambiente" a sinistra, oppure `make reset`.
