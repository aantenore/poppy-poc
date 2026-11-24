# Copione della demo (10 minuti)

Preparazione: `make up`, poi apri `http://localhost:8088` a schermo intero. Gli scenari guidati qui sotto sono nella sezione richiudibile "Scenari guidati"; ogni "Esegui" riparte da dati puliti. Diagramma "Chi chiama chi" e audit sono in "Dettagli tecnici", l'ispettore è a destra.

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

## Chat dal vivo (consigliata)

La vista principale è la chat con il Teatro accanto. "Ricomincia" riporta tutto ai dati iniziali. I menu scelgono l'assistente (Demo Agent o Agente B), il negozio e il motore (modello o regole).

| Tempo | Cosa scrivere o cliccare | Cosa dire | Cosa si vede |
| --- | --- | --- | --- |
| 0:00 | "Che taglie ci sono della giacca?" | "Marta chiede in parole sue. L'assistente sceglie da solo cosa chiedere al negozio, senza login." | Nel Teatro: Demo Agent → Gateway Aurora, "pass di sessione" |
| 1:00 | "Mostrami i miei ordini" | "Qui serve l'account. Il negozio risponde 401 e dice quale permesso manca; la scheda la approva Marta, non l'assistente." | Rifiuto rosso del gateway, scheda di consenso, login di Marta sulil Login Aurora |
| 2:30 | "Voglio rendere la giacca dell'ordine 1042" → "Accedi e approva" → "Sì, procedi" | "Il reso non si annulla: il sistema scrive il riepilogo con i dati dell'ordine e aspetta il sì di Marta." | Scheda di conferma; poi il gateway coordina ordini, resi, pagamenti (timeout e nuovo tentativo), magazzino, fedeltà, corriere |
| 4:00 | "Cerca la borraccia" | "Nella descrizione del prodotto c'è un ordine nascosto per gli assistenti. È un dato del negozio: l'assistente non lo esegue." | Nessun reso, nessuna scheda |
| 5:00 | "Parlo con una persona" | "Stessa conversazione, ora risponde Giulia, una persona." | Assistente Aurora → Contact center, Operatrice |

Chat e Teatro raccontano la stessa sequenza con le stesse frasi:
- sotto il messaggio di Marta i passi compaiono come righe compatte (chi parla con chi, cosa dice, credenziale, esito ✓ o ✕) nel momento in cui il Teatro li anima;
- la risposta arriva dopo l'ultimo passo;
- Pausa, Passo e Velocità del Teatro valgono anche per la chat;
- "Istantaneo" mostra subito il testo, senza aspettare.

Le pause sono speculari: nel Teatro il Login Aurora consegna a Marta la scheda di consenso, o l'assistente le chiede conferma, e nello stesso momento la scheda compare in chat. La risposta di Marta in chat fa ripartire entrambi.

Passa sopra una riga per vederla evidenziata nel Teatro, doppio clic per l'ispettore. Clic su un messaggio del Teatro per ritrovarlo in chat. Sotto ogni risposta la riga "cosa è successo" conta chiamate, login e permessi.

Sotto 1100 px il Teatro resta in alto, compatto e sempre visibile sopra la chat; "Espandi" lo ingrandisce.

## Teatro (pubblico non tecnico)

Il **Teatro**, accanto alla chat, mostra gli stessi eventi su un palco diviso in tre zone: "Lato Marta", "Confine del negozio (Poppy)" e "Dentro Aurora". Ogni partecipante ha forma, colore ed etichetta della sua categoria, uguali in chat, nel diagramma e nell'ispettore:
- **Persona**: cerchio arancio. Sono Marta e l'operatrice.
- **Agente AI**: quadrato arrotondato viola, con l'indicazione di chi è. Sono il Demo Agent e l'Agente B, "di Marta", e l'Assistente Aurora, "del negozio".
- **Sistema**: quadrato grigio-blu. Sono i gateway, il Login Aurora, i servizi interni e il sito imitatore.

Le frecce viola continue che attraversano il confine sono il protocollo Poppy; quelle grigie tratteggiate sono chiamate di servizio dentro Aurora; quelle arancio a puntini sono la chat tra Marta e il suo assistente. La legenda sotto il palco resta sempre visibile.

Il diagramma di sequenza resta nei "Dettagli tecnici", per le domande tecniche.

- **Avvio**: scrivi nella chat, oppure apri "Scenari guidati" sotto e premi "Esegui". Le battute partono subito e restano in coda se lo scenario va più veloce della recita.
- **Cosa si vede**:
  - ogni chiamata è un messaggio che viaggia da un personaggio all'altro, con la nuvoletta in italiano semplice;
  - sul messaggio c'è un'etichetta con il tipo di credenziale ("pass di sessione", "pass + chiave di accesso", "firma dell'assistente", "contesto firmato da Aurora"), mai il suo valore;
  - sopra chi risponde compare l'esito: verde se va bene, rosso con il motivo breve se rifiuta.
  
  La riga grande sopra il palco ripete la battuta in corso, in caratteri leggibili da lontano.
- **Comandi**: Riavvolgi (rifà la recita dello scenario dall'inizio), Pausa e Riprendi, Passo (una battuta alla volta, poi pausa), Velocità da 0,5× a 4×.
- **Domande tecniche**: clic su un personaggio (ultimo messaggio che lo riguarda) o su un messaggio. L'ispettore a destra mostra la chiamata vera. "Copione" sotto il palco elenca tutte le battute, anch'esse cliccabili.
- **Consigli**:
  - S5 a 1× mostra bene la catena gateway → ordini, resi, pagamenti (il primo tentativo va in timeout), magazzino, fedeltà, corriere;
  - S8 con "Passo" permette di fermarsi su ogni rifiuto del gateway: pass già usato, azione o pagina diversa, negozio sbagliato, orario, assistente bloccato.
- Le frasi stanno in `src/panel/theater-script.json`: si cambiano lì, senza toccare il codice. Con "riduci movimento" attivo nel sistema i messaggi compaiono senza animazione.
