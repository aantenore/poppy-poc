# Copione della demo (10 minuti)

Preparazione: `make up`, poi apri `http://localhost:8088` a schermo intero. Il diagramma di sequenza è in alto; la chat è in basso a tutta larghezza (circa 40% dell'altezza, regolabile trascinando il bordo). Clic su una freccia: si apre il dettaglio.

Introduzione (nulla da cliccare): "Marta usa un assistente personale. Aurora ha un negozio online e tanti sistemi dietro. Vediamo cosa può fare l'assistente senza integrazioni su misura, con quali permessi, e come Aurora resta in controllo." Il pannello è vuoto e c'è la legenda dei colori.

Chiusura: "Un'integrazione, molti agenti. Permessi scelti da Marta, rifiuti che spiegano cosa manca, e un'azienda che traccia ogni chiamata."

Se qualcosa va storto: "Ricomincia" nella barra in alto, oppure `make reset`.

## Chat dal vivo (consigliata)

Il diagramma è in alto, la chat in basso e si riduce a un solo campo di testo. Prodotti, carrello e ordini arrivano anche come card con foto: taglia e "Aggiungi al carrello", "Procedi al checkout", "Rendi" scrivono la frase in chat come se Marta la digitasse, poi consenso e conferme restano quelli di sempre. "Ricomincia" riporta tutto ai dati iniziali. Il menu ⚙ ha due voci: Motore (modello o regole) e Istantaneo.

La chat copre solo quattro percorsi: catalogo, carrello e checkout, storico ordini, reso. Qualsiasi altra richiesta riceve "Posso aiutarti con catalogo, carrello e acquisto, ordini e resi." Gli esempi seguono l'ordine della demo.

| Tempo | Cosa scrivere o cliccare | Cosa dire | Cosa si vede |
| --- | --- | --- | --- |
| 0:00 | "Cerca una giacca" | "Marta chiede in parole sue. L'assistente sceglie da solo cosa chiedere al negozio, senza login: prodotti, taglie e disponibilità." | AI agente di Marta → Gateway, "pass di sessione"; catalogo e magazzino tra i servizi interni |
| 0:45 | "Aggiungi la giacca taglia M al carrello" → "Mostrami il carrello" | "Il carrello è della sessione, come per un visitatore anonimo sul sito: nessun login, nessun permesso." | `POST /cart/items` e `GET /cart` con il solo header di sessione |
| 1:45 | "Procedi al checkout" → "Accedi su Aurora" → "Autorizza" → "Conferma" | "Comprare non si annulla. Al primo accesso Marta vede tutti i permessi che la demo userà (acquisti, ordini, resi) e può togliere quelli che non vuole: un solo login. Poi il codice scrive il riepilogo (articoli, totale, indirizzo, pagamento salvati) e aspetta il sì di Marta. Il pagamento è simulato." | Scheda di consenso per `orders:create` (l'agente sa dallo strumento che serve, prima di chiamare il negozio), login di Marta, `GET /checkout` per il riepilogo, poi `POST /checkout`: addebito simulato, nuovo ordine, carrello svuotato |
| 3:00 | "Mostrami i miei ordini" | "Il permesso per gli ordini Marta l'ha già dato al primo accesso: nessun nuovo login. L'ordine appena fatto è già nello storico." | Elenco con il nuovo ordine, senza scheda di consenso |
| 4:00 | "Voglio rendere la giacca dell'ordine 1042" → "Conferma" | "Il reso non si annulla: il sistema scrive il riepilogo con i dati dell'ordine e aspetta il sì di Marta." | Scheda di conferma; poi il gateway coordina ordini, resi, pagamenti (rimborso), magazzino, corriere |

I passi stanno nel diagramma; la chat mostra solo i messaggi e le schede:
- la risposta arriva quando il diagramma disegna l'ultimo passo del turno;
- Pausa, Passo e Velocità valgono anche per la chat; "Istantaneo" (menu ⚙) mostra subito il testo;
- "Accedi su Aurora" apre la pagina di login del negozio simulata nel pannello: utente di Marta già scritto, password inserita dal server (non passa dal pannello), permessi da spuntare, "Autorizza" o "Rifiuta". Dietro, il server fa davvero PAR, login e consenso sul login di Aurora; nel diagramma si vedono Marta che apre la pagina, accede, approva, il ritorno all'agente con il codice e lo scambio del codice con il token;
- quando l'agente chiede un consenso o una conferma, la riga del diagramma prende un bordo ambra e nello stesso momento la scheda compare in chat. La risposta di Marta fa ripartire entrambi.

Ogni turno si apre con una riga di separazione con l'ora e la frase di Marta (con "da un altro pannello" se l'ha scritta un altro browser sullo stesso stack). Gli esempi di frasi sono chip nella chat, sopra il campo di testo: si vedono finché Marta non ha scritto nulla (anche dopo "Ricomincia") e restano disattivati mentre un turno è in corso.

Lo stato è sempre scritto nella barra in alto: "Il modello sta pensando · 6 s", "Serve la tua risposta: consenso", "In pausa · premi ▶", "Diagramma al passo 12 di 38", con "Salta alla fine" che disegna subito le righe rimaste. Un turno dura al massimo circa 6 s a 1×: più passi ha, più brevi sono (il valore è `pace` in `src/panel/sequence-script.json`). Discovery e chiamate interne sono righe proprie, ognuna con la sua modale; il budget per turno le rende più rapide quando sono tante (con `groupRows: true` nello script tornano raggruppate in una riga espandibile). Se un'altra scheda del browser era in primo piano, al ritorno il diagramma recupera i passi arretrati.

## Diagramma di sequenza

Il diagramma occupa tutta la finestra, con le intestazioni delle colonne fisse in alto; la chat lo popola riga per riga, ognuna con il suo numero di passo. Colonne, da sinistra:
1. Marta (Persona).
2. AI agente di Marta (Agente AI): il Demo Agent.
3. Gateway (Sistema).
4. Login Aurora (Sistema).
5. Servizi interni (Sistema): una sola colonna. Un clic sull'intestazione la espande in una colonna per ogni servizio coinvolto (catalogo, magazzino, ordini, resi, pagamenti, corriere); un altro clic la raggruppa.

Ogni partecipante ha forma, colore ed etichetta della sua categoria: Persona (cerchio arancio), Agente AI (quadrato arrotondato viola), Sistema (rettangolo ardesia). Una fascia viola molto tenue dietro Gateway e Login marca il confine del negozio.

- **Frecce**: viola continua = protocollo Poppy, attraversa il confine del negozio; grigia tratteggiata = chiamata di servizio interna; arancio a puntini = chat tra Marta e il suo assistente. La risposta è una freccia più sottile verso chi ha chiesto. Le decisioni di un sistema (per esempio "Rifiuta: pass già usato") sono note sulla sua colonna.
- **Badge**: alla fine della freccia, prima il tipo di credenziale ("pass di sessione", "pass + chiave di accesso", "firma dell'assistente", "contesto firmato da Aurora"), mai il suo valore; poi l'esito: verde se va bene, rosso con il motivo breve se rifiuta, ambra per una pausa (consenso o conferma).
- **Comandi** (barra in alto): Riavvolgi, Pausa/Riprendi, Passo (una riga alla volta), Velocità da 0,5× a 4×. La legenda è nell'icona "?". Se scorri verso l'alto, il diagramma non ti riporta giù: compare "Nuove interazioni ↓".
- **Dettaglio di un'interazione**: clic (o Tab e Invio) su una freccia apre una finestra con cinque schede:
  - Spiegazione: cosa succede, perché, cosa permette, con il link alla sezione della spec Poppy o all'RFC (per esempio §5.3 Session header, RFC 6750 per 401/403, RFC 9126 PAR, RFC 7636 PKCE). I testi stanno in `src/panel/explanations.json`;
  - Richiesta e Risposta: metodo, URL, header e body formattati, con i campi colorati per origine (Poppy, standard, Aurora) e lo status spiegato ("401 · manca il login o il permesso");
  - Credenziali: header di sessione, delega e firma del PA decodificati in tabella (campo, valore, cosa significa), firma oscurata; di token, codici, verifier PKCE e password solo tipo e lunghezza;
  - Collegate: durata, Session pseudonima, id della richiesta e le chiamate legate (il 401, il login che ne segue, il nuovo tentativo riuscito, le chiamate interne), evidenziate anche nel diagramma.

  ← e → passano all'interazione precedente o successiva; Esc, la ✕ o un clic fuori chiudono, e la riga resta evidenziata. "Copia come curl" copia la richiesta con segnaposto (`${ACCESS_TOKEN}`, `${POPPY_SESSION}`…) al posto dei segreti. Il dettaglio legge solo ciò che è già registrato: non rifà la chiamata.
- **Consigli**: il reso a 1× mostra la catena gateway → ordini, resi, pagamenti, magazzino, corriere; con "Servizi interni" espansa ogni servizio ha la sua colonna.
- Le frasi stanno in `src/panel/sequence-script.json`: si cambiano lì, senza toccare il codice. Con "riduci movimento" attivo nel sistema le frecce compaiono senza animazione.
