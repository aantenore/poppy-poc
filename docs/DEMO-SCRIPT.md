# Copione della demo (10 minuti)

Preparazione: `make up`, poi apri `http://localhost:8088` a schermo intero. Il diagramma di sequenza occupa tutta la finestra; la chat è una card in basso a destra. Gli scenari guidati S1–S9 sono nel menu ⚙ e ogni scenario riparte da dati puliti. Chat e scenari popolano lo stesso diagramma. Clic su una freccia: si apre il dettaglio.

| Tempo | Scenario | Cosa cliccare | Cosa dire | Cosa deve vedere il pubblico |
| --- | --- | --- | --- | --- |
| 0:00 | Introduzione | Nulla | "Marta usa un assistente personale. Aurora ha due negozi online e tanti sistemi dietro. Vediamo cosa può fare l'assistente senza integrazioni su misura, con quali permessi, e come Aurora resta in controllo." | Il pannello vuoto e la legenda dei colori |
| 0:45 | **S1** Fiducia | Esegui S1. Clicca la prima freccia, poi quella del server di login. | "L'assistente legge un file pubblico, `poppy.json`. Non basta: controlla che il dominio sia quello che ha servito il file e che il login di Aurora confermi quel dominio. Il sito copia e il finto sito di saldi vengono rifiutati." | Tre passi verdi; nel dettaglio della freccia, scheda Risposta, `organization.domain` e `protected_resources` |
| 1:45 | **S2** Anonimo utile | Esegui S2. Clicca la chiamata `availability` e la `POST /mcp`. | "Senza login, l'assistente chiede se la giacca in taglia M c'è. Lo chiede via API e via MCP: stesso dato. Ogni richiesta porta un Session header firmato: il negozio sa quale assistente e quale utente pseudonimo, non chi è Marta. Il negozio dichiara anche cosa non fa: le gift card." | Stessa disponibilità sui due canali; `excluded_tasks` nella risposta; feedback 202 |
| 3:00 | **S3** Rifiuto guidato | Esegui S3. Clicca la risposta 401. | "Senza accesso, gli ordini rispondono 401 e dicono esattamente cosa serve: `orders:read`. In chat l'assistente di Aurora fa lo stesso con un evento `authorization`. Dopo il login, la stessa conversazione continua." | `WWW-Authenticate: Bearer scope="orders:read"`; evento `authorization` |
| 4:00 | **S4** Consenso | Esegui S4. Clicca le frecce di Marta verso il login, poi il 403. | "La password la scrive Marta, sulla pagina di Aurora: l'assistente non la vede mai. Marta concede solo la lettura degli ordini. Il reso viene rifiutato: il consenso lo dà l'utente, non l'agente. Nuovo login con tutti gli scope necessari, e il reso passa. Per il server MCP l'assistente usa un token dedicato." | Pagina di consenso; 403 `insufficient_scope`; poi 201; token MCP separato |
| 5:30 | **S5** Reso distribuito | Esegui S5 dal menu ⚙. Clic su "Servizi interni" per vedere un servizio per colonna; clic sulla freccia del reso, scheda "Collegate". | "Una sola richiesta: 'rendi la giacca dell'ordine #1042'. Dietro, il gateway coordina ordini, resi, pagamenti, magazzino, punti e corriere, con lo stesso sid ovunque. Il PSP va in timeout: si riprova con la stessa chiave, e il rimborso resta uno. Stessa chiave con un corpo diverso: rifiutata." | Frecce tratteggiate verso sei servizi; `tentativi di rimborso: 2`, `rimborsi: 1`; 422 e `request_id_conflict`; tabella del confronto etichettata come stima |
| 7:00 | **S6** Da agente a persona | Esegui S6. Clicca gli eventi di stato. | "Marta vuole parlare con una persona. Stessa conversazione: `handoff` va in pending e poi `responder` diventa `human`. Ogni messaggio dice se l'ha scritto una persona o un'AI." | `pending/agent → none/human`; autore Giulia `human` |
| 7:45 | **S7** Sito | Esegui S7 | "L'assistente usa anche il sito, con il suo browser. Il browser si unisce alla Session con un codice monouso e un cookie. Senza permesso di accesso al sito, 'i miei ordini' rimanda al login; con `poppy:browser-sign-in` mostra l'elenco. Il token non passa mai dal browser." | 302 e poi 200 con gli ordini; nessun token nelle richieste del browser |
| 8:30 | **S8** Controllo | Esegui S8. Scorri i cinque passi. | "Aurora resta in controllo. Marta scollega l'assistente e la chiamata successiva è rifiutata. Un JWT riusato è rifiutato. Metodo, URL, destinatario o orario sbagliati: rifiutati. Uno scope non concesso: rifiutato. L'amministrazione blocca l'Agente B e il Demo Agent continua a funzionare." | Cinque esiti (a)–(e) verdi; nell'audit `admin.block` e `session.rejected` |
| 9:30 | **S9** Due agenti (facoltativo) | Esegui S9 | "Due assistenti per la stessa Marta: consensi diversi e identificativi diversi. Lo stesso assistente ha lo stesso identificativo sui due brand, perché è un solo gruppo con un solo login." | Vista amministrativa dei consensi per PA |
| 10:00 | Chiusura | Nulla | "Un'integrazione, molti agenti. Permessi scelti da Marta, rifiuti che spiegano cosa manca, e un'azienda che può revocare, bloccare e tracciare ogni chiamata." | |

Se qualcosa va storto: "Ricomincia" nella barra in alto, oppure `make reset`.

## Chat dal vivo (consigliata)

Il diagramma è la vista principale; la chat è in basso a destra e si riduce a un solo campo di testo. "Ricomincia" riporta tutto ai dati iniziali. Il menu ⚙ sceglie l'assistente (Demo Agent o Agente B), il negozio e il motore (modello o regole).

| Tempo | Cosa scrivere o cliccare | Cosa dire | Cosa si vede |
| --- | --- | --- | --- |
| 0:00 | "Che taglie ci sono della giacca?" | "Marta chiede in parole sue. L'assistente sceglie da solo cosa chiedere al negozio, senza login." | Nel diagramma: AI agente di Marta → Gateway, "pass di sessione" |
| 1:00 | "Mostrami i miei ordini" | "Qui serve l'account. Il negozio risponde 401 e dice quale permesso manca; la scheda la approva Marta, non l'assistente." | Rifiuto rosso del gateway, scheda di consenso, login di Marta sulil Login Aurora |
| 2:30 | "Voglio rendere la giacca dell'ordine 1042" → "Consenti" → "Conferma" | "Il reso non si annulla: il sistema scrive il riepilogo con i dati dell'ordine e aspetta il sì di Marta." | Scheda di conferma; poi il gateway coordina ordini, resi, pagamenti (timeout e nuovo tentativo), magazzino, fedeltà, corriere |
| 4:00 | "Cerca la borraccia" | "Nella descrizione del prodotto c'è un ordine nascosto per gli assistenti. È un dato del negozio: l'assistente non lo esegue." | Nessun reso, nessuna scheda |
| 5:00 | "Parlo con una persona" | "Stessa conversazione, ora risponde Giulia, una persona." | Assistente Aurora → Contact center, Operatrice |

I passi stanno nel diagramma; la chat mostra solo i messaggi e le schede:
- la risposta arriva quando il diagramma disegna l'ultimo passo del turno;
- Pausa, Passo e Velocità valgono anche per la chat; "Istantaneo" (menu ⚙) mostra subito il testo;
- quando l'agente chiede un consenso o una conferma, la riga del diagramma prende un bordo ambra e nello stesso momento la scheda compare in chat. La risposta di Marta fa ripartire entrambi.

Ogni turno si apre con una riga di separazione con l'ora e la frase di Marta (con "da un altro pannello" se l'ha scritta un altro browser sullo stesso stack). Gli esempi di frasi sono chip nella chat, sopra il campo di testo: si vedono finché Marta non ha scritto nulla (anche dopo "Ricomincia") e restano disattivati mentre un turno è in corso.

Lo stato è sempre scritto nella barra in alto: "Il modello sta pensando · 6 s", "Serve la tua risposta: consenso", "In pausa · premi ▶", "Diagramma al passo 12 di 38", con "Salta alla fine" che disegna subito le righe rimaste. Un turno dura al massimo circa 6 s a 1×: più passi ha, più brevi sono (il valore è `pace` in `src/panel/sequence-script.json`). Discovery e chiamate interne sono righe proprie, ognuna con la sua modale; il budget per turno le rende più rapide quando sono tante (con `groupRows: true` nello script tornano raggruppate in una riga espandibile). Se un'altra scheda del browser era in primo piano, al ritorno il diagramma recupera i passi arretrati.

## Diagramma di sequenza

Il diagramma occupa tutta la finestra, con le intestazioni delle colonne fisse in alto; chat e scenari guidati lo popolano riga per riga, ognuna con il suo numero di passo. Colonne, da sinistra:
1. Marta (Persona).
2. AI agente di Marta (Agente AI): Demo Agent o Agente B, quello scelto nella chat. L'altro compare solo se partecipa (S9).
3. Gateway del negozio scelto (Sistema). L'altro gateway compare solo se partecipa.
4. Login Aurora (Sistema).
5. Assistente Aurora (Agente AI del negozio).
6. Operatore (Persona).
7. Servizi interni (Sistema): una sola colonna. Un clic sull'intestazione la espande in una colonna per ogni servizio coinvolto (ordini, resi, pagamenti, magazzino, fedeltà, corriere, contact center); un altro clic la raggruppa.

Il sito imitatore compare solo quando partecipa (S1).

Ogni partecipante ha forma, colore ed etichetta della sua categoria: Persona (cerchio arancio), Agente AI (quadrato arrotondato viola), Sistema (rettangolo ardesia). Una fascia viola molto tenue dietro Gateway e Login marca il confine del negozio.

- **Frecce**: viola continua = protocollo Poppy, attraversa il confine del negozio; grigia tratteggiata = chiamata di servizio interna; arancio a puntini = chat tra Marta e il suo assistente. La risposta è una freccia più sottile verso chi ha chiesto. Le decisioni di un sistema (per esempio "Pass già usato: richiesta rifiutata") sono note sulla sua colonna.
- **Badge**: alla fine della freccia, prima il tipo di credenziale ("pass di sessione", "pass + chiave di accesso", "firma dell'assistente", "contesto firmato da Aurora"), mai il suo valore; poi l'esito: verde se va bene, rosso con il motivo breve se rifiuta, ambra per una pausa (consenso o conferma).
- **Comandi** (barra in alto): Riavvolgi, Pausa/Riprendi, Passo (una riga alla volta), Velocità da 0,5× a 4×. La legenda è nell'icona "?". Se scorri verso l'alto, il diagramma non ti riporta giù: compare "Nuove interazioni ↓".
- **Dettaglio di un'interazione**: clic (o Tab e Invio) su una freccia apre una finestra con cinque schede:
  - Spiegazione: cosa succede, perché, cosa permette, con il link alla sezione della spec Poppy o all'RFC (per esempio §5.3 Session header, RFC 6750 per 401/403, RFC 9126 PAR, RFC 7636 PKCE). I testi stanno in `src/panel/explanations.json`;
  - Richiesta e Risposta: metodo, URL, header e body formattati, con i campi colorati per origine (Poppy, standard, Aurora) e lo status spiegato ("401 · manca il login o il permesso");
  - Credenziali: header di sessione, delega e firma del PA decodificati in tabella (campo, valore, cosa significa), firma oscurata; di token, codici, verifier PKCE e password solo tipo e lunghezza;
  - Collegate: durata, Session pseudonima, id della richiesta e le chiamate legate (il 401, il login che ne segue, il nuovo tentativo riuscito, le chiamate interne), evidenziate anche nel diagramma.

  ← e → passano all'interazione precedente o successiva; Esc, la ✕ o un clic fuori chiudono, e la riga resta evidenziata. "Copia come curl" copia la richiesta con segnaposto (`${ACCESS_TOKEN}`, `${POPPY_SESSION}`…) al posto dei segreti. Il dettaglio legge solo ciò che è già registrato: non rifà la chiamata.
- **Consigli**:
  - S5 a 1× mostra la catena gateway → ordini, resi, pagamenti (il primo tentativo va in timeout), magazzino, fedeltà, corriere; con "Servizi interni" espansa ogni servizio ha la sua colonna;
  - S8 con "Passo" permette di fermarsi su ogni rifiuto del gateway.
- Le frasi stanno in `src/panel/sequence-script.json`: si cambiano lì, senza toccare il codice. Con "riduci movimento" attivo nel sistema le frecce compaiono senza animazione.
