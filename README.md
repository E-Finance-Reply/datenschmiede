# Datenschmiede

[![Neueste Version](https://img.shields.io/github/v/release/E-Finance-Reply/datenschmiede?label=Version)](https://github.com/E-Finance-Reply/datenschmiede/releases/latest)

Eine VS-Code-Extension für **synthetische Testdaten**: Tabellen visuell
definieren, Spalten mit Generatoren belegen, Tabellen zu Projekten bündeln
und die Daten vektorisiert über **pandas/numpy** erzeugen — als **CSV,
Excel, JSON, XML, SQL-Skript, Parquet, mit fester Satzlänge oder über einen
eigenen Dateigenerator**, mit konsistenten Fremdschlüssel-Beziehungen über
beliebig viele Ebenen.

Alle Dateitypen sind unter der Haube normale Klartext-Dateien (TOML bzw.
CSV) und damit git-freundlich; die Extension stellt dafür grafische Custom
Editoren bereit. Wer lieber den Rohtext bearbeitet, öffnet jede Datei per
Rechtsklick auf den Tab → **„Reopen Editor With…“** als Text — mit
Syntaxhervorhebung (auch in Diffs und bei Merge-Konflikten): Abschnitte,
Schlüssel, Werte und `{platzhalter}` in den TOML-Dateien, der Python-Code der
Generatoren als Python.

| Dateityp | Inhalt | Anlegen über Befehl |
| --- | --- | --- |
| `.td` | Eine Tabellendefinition (Spalten, Schlüssel, Generatoren, Ausgabe) | **Datenschmiede: Neue Tabelle erstellen…** |
| `.lkp` | Eine Nachschlageliste (gewichtete Wertezeilen) | **Datenschmiede: Neue Nachschlageliste erstellen…** |
| `.tdgen` | Ein benutzerdefinierter Generator (Python, als Notebook) | **Datenschmiede: Neuen Generator erstellen…** |
| `.filegen` | Ein eigener Dateigenerator (Python, als Notebook) | **Datenschmiede: Neuen Dateigenerator erstellen…** |
| `.tdchain` | Eine Verknüpfungskette (zusammengehörige Datensätze über mehrere Tabellen) | **Datenschmiede: Neue Verknüpfungskette erstellen…** |
| `.tdproject` | Ein Testdatenprojekt (Tabellenauswahl, Anzahlen, Ketten, Interpreter, Ausgabeordner) | **Datenschmiede: Neues Testdatenprojekt erstellen…** |

**Referenzen über logische Namen**: Tabellen werden als `schema.name`
referenziert, Nachschlagelisten und Verknüpfungsketten über ihren Namen,
Generatoren als `custom:<name>` — nie über Dateipfade. Dateien dürfen also umbenannt und
verschoben werden, ohne Referenzen zu brechen; wird ein *Name* geändert,
lassen sich die Verweise darauf nachziehen (siehe
[Umbenennen und Verwendungen](#umbenennen-und-verwendungen)), und was sich
nicht mehr auflösen lässt, melden alle betroffenen Stellen als Problem.

Die Befehle zum Anlegen stehen in der Befehlspalette, im Kontextmenü des
Explorers unter **Datenschmiede** und als **+** in der Titelzeile jeder
Ansicht der Seitenleiste. Aus dem Explorer heraus landet die neue Datei im
angeklickten Ordner; sonst fragt der Befehl nach dem Ordner und schlägt
zuerst die vor, in denen schon Dateien dieser Art liegen (gibt es nur einen
Ort, entfällt die Frage).

Die eigene **Seitenleiste** (Symbol „Datenschmiede“ in der Aktivitätsleiste)
zeigt alle Dateien des Workspace in fünf Ansichten — **Projekte**, **Schema**
(die Tabellen als Baum ihrer Namensräume, über **„Schema filtern…“**
eingrenzbar, mit **„Schema-Filter aufheben“** wieder vollständig und mit
**„Alle aufklappen“** ganz geöffnet), **Ketten**, **Nachschlagelisten** und
**Generatoren** (Spalten- und Dateigeneratoren) —, jeweils unter dem Namen aus der Datei: der Tooltip zeigt
die Beschreibung, ein Klick öffnet den Editor. Ein Projekt lässt sich direkt
aus seiner Zeile **erzeugen**, eine Tabelle als **Vorschau** öffnen (Symbol in
der Zeile oder Kontextmenü); das Kontextmenü jeder Datei bietet außerdem
**„Als Text öffnen“** (die TOML-Datei statt des Editors) und **„Im Explorer
anzeigen“**. Dieselben beiden Aktionen stehen im Explorer unter
**Datenschmiede**: „Testdaten generieren“ auf einer `.tdproject`,
„Datei-Vorschau“ auf einer `.td`. Eine leere Ansicht sagt, wofür sie da ist, und bietet das
Anlegen der ersten Datei an.

## Installation

Die Extension wird nicht über den Marketplace verteilt, sondern als
`.vsix`-Paket. Die neueste Version liegt immer unter
**[datenschmiede-td.vsix](https://github.com/E-Finance-Reply/datenschmiede/releases/latest/download/datenschmiede-td.vsix)**,
ältere Versionen unter
[Releases](https://github.com/E-Finance-Reply/datenschmiede/releases). Die Datei in
VS Code über die Befehlspalette → **„Extensions: Install from VSIX…“**
auswählen. Auf der Kommandozeile geht dasselbe mit:

```bash
code --install-extension datenschmiede-td.vsix
```

Die Python-Extension (`ms-python.python`) ist als `extensionDependencies`
deklariert und wird beim Einspielen normalerweise automatisch mitinstalliert;
schlägt das fehl (etwa ohne Marketplace-Zugriff), muss sie vorher installiert
werden. Für den eigentlichen Lauf braucht es zusätzlich ein Python 3.10+ mit
`pandas`/`numpy` — siehe [Python-Interpreter](#python-interpreter).

Ein Paket selbst bauen (Ergebnis: `datenschmiede-td-<version>.vsix` im
Projektordner):

```bash
npm install
npm run vsix
```

## Beispielprojekt

Unter [`samples/`](samples/) liegen **zwei Beispielprojekte**, die zusammen
jede Funktion der Erweiterung zeigen — 16 Tabellen, 5 Nachschlagelisten, 7
eigene Generatoren, 2 eigene Dateigeneratoren und eine Verknüpfungskette,
jede Datei mit einer ausführlichen Markdown-Beschreibung, welche Funktion sie
demonstriert.

[`samples/webshop.tdproject`](samples/webshop.tdproject) — **die
Beziehungen**: sieben Tabellen in zwei Namensräumen (`shop.core` und
`shop.sales`), FK-Ketten über drei Ebenen, Kardinalitäten, führende
Nachschlageliste, temporäre Tabelle als Wertevorrat, eine **Hierarchie**
(Kunden werben Kunden: `geworben_von` verweist auf die eigene Tabelle), ein
**Fremdschlüssel mit Bedingung** (eine Lieferung gibt es nur zu versandten
und gelieferten Bestellungen), Bestellungen als **JSON mit
verschachtelten Kind-Datensätzen** (jede Bestellung enthält ihre Positionen
und ihre Lieferung) und eine **Verknüpfungskette**
([`lieferung_schweiz.tdchain`](samples/chains/lieferung_schweiz.tdchain):
ein Schweizer Kunde, eine seiner gelieferten Bestellungen und deren
zugestellte Lieferung, 25-mal). **Seed** und
**Stichtag** sind gesetzt, jeder Lauf erzeugt also dieselben Datensätze.

[`samples/exporte.tdproject`](samples/exporte.tdproject) — **die
Ausgabeformate**: je eine eigenständige Tabelle pro Dateityp, alle ohne
Fremdschlüssel und damit direkt über die **Vorschau** ausprobierbar:

- [`vertriebsbericht.td`](samples/tables/export/vertriebsbericht.td) —
  **Excel** mit Blattnamen aus Variablen, Startzelle `B3`, fixierter
  Kopfzeile und Autofilter
- [`kundenprofile.td`](samples/tables/export/kundenprofile.td) — **JSON**
  mit verschachtelter Zielstruktur (Objekte, Array, Werttypen, feste Texte)
- [`bestellnachricht.td`](samples/tables/export/bestellnachricht.td) —
  **XML** mit Attributen, verschachtelten Elementen, wiederholten
  gleichnamigen Elementen und Deklaration
- [`zahlungsavis.td`](samples/tables/export/zahlungsavis.td) — **feste
  Satzlänge** im Stil einer Zahlungsdatei (132 Zeichen je Satz, null- und
  leerzeichengefüllte Felder, CRLF, eigene Kodierung)
- [`ereignisstrom.td`](samples/tables/export/ereignisstrom.td) — **JSON
  Lines**: ein Datensatz je Zeile, ASCII-Maskierung, ohne eigene Struktur
- [`partnerexport.td`](samples/tables/export/partnerexport.td) mit
  [`csv_mit_kopfblock.filegen`](samples/filegen/csv_mit_kopfblock.filegen) —
  ein **eigener Dateigenerator**: CSV mit fünf Informationszeilen davor,
  Leerzeilen als Reserve und der Kopfzeile exakt in Zeile 20
- [`api_lieferung.td`](samples/tables/export/api_lieferung.td) mit
  [`json_umschlag.filegen`](samples/filegen/json_umschlag.filegen) — ein
  eigener Dateigenerator **mit Zielstruktur**: die Nutzlast wird im Table
  Editor gepflegt, der Generator legt nur den Umschlag darum
- [`artikelstamm.td`](samples/tables/export/artikelstamm.td) — ein
  **SQL-Skript** für BigQuery: `CREATE TABLE` mit Primärschlüssel, danach
  `INSERT` in Blöcken, die Werte typgerecht und leere als `NULL`
- [`messwerte.td`](samples/tables/export/messwerte.td) — **Parquet**: jede
  Spalte in ihrem Datentyp, exakte Dezimalzahlen, Zstandard-Kompression

## Tabellen aus Bestand importieren

Tabellendefinitionen müssen nicht von Hand entstehen: **„Datenschmiede:
Tabellen importieren…“** leitet sie aus dem ab, was Tabellen schon
beschreibt. Der Befehl steht in der Befehlspalette, im Kontextmenü des
Explorers unter **Datenschmiede** (der angeklickte Ordner ist dann das Ziel)
und in der Titelzeile der Ansicht **Schema**.

| Quelle | Was gelesen wird | Was daraus entsteht |
| :--- | :--- | :--- |
| **SQL-Skript** | `CREATE TABLE`-Anweisungen aus einer Datei, der Zwischenablage oder dem aktiven Editor | Tabellen mit Typen, Primär- und Fremdschlüsseln, `NOT NULL`, `UNIQUE`, Kommentaren |
| **BigQuery-Schemaexport** | das gespeicherte Ergebnis einer Abfrage auf `INFORMATION_SCHEMA` (CSV, JSON, JSON Lines) | dasselbe, dazu verschachtelte Felder und auf Wunsch Zeilenanzahlen |
| **Kopfzeile von Datendateien** | die erste Zeile von CSV-Dateien und ein Blick auf die ersten 200 Zeilen | je Datei eine Tabelle, Spalten mit erratenem Typ |
| **Profil von Datendateien** | CSV-, Excel-, JSON- und Parquet-Dateien, vollständig, mit Python | Typen, Leer-Anteile, Eindeutigkeit, Wertebereiche, Sequenzen, Wertelisten, Beziehungen zwischen den Dateien |

Jede Quelle endet im selben **Review**: einer Seite, die zeigt, was gefunden
wurde, bevor irgendetwas geschrieben wird.

### Review

- **Ziel**: der Ordner unterhalb des Workspace-Ordners, die Ablage
  (`tables/<Schema>/<Name>.td` und `lookups/<Name>.lkp`, oder alles in einen
  Ordner), der **Dateityp** der neuen Tabellen („wie die Quelle nahelegt“:
  ein SQL-Skript im erkannten Dialekt für Tabellen aus einer Datenbank, das
  Format der Ausgangsdatei für Tabellen aus Datendateien) und auf Wunsch ein
  **Testdatenprojekt** mit allen importierten Tabellen.
- **Tabellen**: jede lässt sich abwählen, umbenennen und einem Schema
  zuordnen; mit Projekt kommt die Datensatzanzahl dazu — für eine Tabelle,
  die an einem Fremdschlüssel hängt, je Elternsatz. Aufgeklappt zeigt eine
  Tabelle ihre **Spalten**: abwählbar, umbenennbar, mit Typ, PK, FK
  (abschaltbar), Eindeutigkeit, Leer-Anteil, dem vorgesehenen Generator und
  Hinweisen, wo beim Übernehmen etwas verloren geht.
- **Kollisionen**: gibt es eine Tabelle dieses Namens im Workspace schon, ist
  die importierte zunächst abgewählt. Sie lässt sich umbenennen oder — nur
  ausdrücklich, mit Rückfrage — die vorhandene Datei **an ihrem Ort
  ersetzen**, sodass Projekte, die sie nennen, weiter stimmen. Zwei Tabellen
  eines Namens, ein belegter Listen- oder Projektname oder ein Ordner
  außerhalb des Workspace sperren den Import, bis sie geklärt sind.
- **Schreiben**: alle Dateien entstehen in einem Schritt; ein **Rückgängig**
  nimmt den ganzen Import zurück. Danach öffnet sich das neue Projekt bzw.
  die erste Tabelle.

Jede importierte Spalte bekommt einen Generator, sodass die Tabellen sofort
lauffähig sind: Fremdschlüssel den Fremdschlüssel-Generator, hochgezählte
Schlüssel eine **laufende Nummer**, `ENUM`-Spalten eine **Auswahl** aus ihren
Werten — und Spalten, deren **Name** sagt, was sie enthalten (`vorname`,
`last_name`, `plz`, `ort`, `telefon`, `iban`, `firma` …), den passenden
Faker-Generator; `email` wird zum Typ E-Mail. Mehrdeutige Namen (`name`,
`land`) bleiben beim Standard ihres Typs.

### SQL-Skript

Gelesen werden die Dialekte **Standard-SQL, BigQuery, PostgreSQL, SQL Server
und MySQL/MariaDB**; welcher vorliegt, wird am Skript erkannt. Neben
`CREATE TABLE` zählen `ALTER TABLE … ADD PRIMARY KEY/FOREIGN KEY/UNIQUE`,
`COMMENT ON TABLE/COLUMN`, `CREATE UNIQUE INDEX` und die Kommentare der
Dialekte (`COMMENT '…'`, `OPTIONS(description=…)`, `MS_Description`). Alles
andere — `INSERT`, `CREATE INDEX`, Prozeduren — wird übersprungen und
gezählt; `CREATE TABLE … AS SELECT` ergibt keine Tabelle, weil das Skript
ihre Spalten nicht nennt.

| Typ der Tabelle | SQL-Typen |
| :--- | :--- |
| Ganzzahl | `INT`, `INTEGER`, `SMALLINT`, `BIGINT`, `TINYINT`, `INT64`, `SERIAL` … |
| Dezimalzahl | `DECIMAL`, `NUMERIC`, `NUMBER`, `MONEY`, `BIGNUMERIC` |
| Gleitkommazahl | `FLOAT`, `REAL`, `DOUBLE PRECISION`, `FLOAT64` |
| Wahrheitswert | `BOOL`, `BOOLEAN`, `BIT`, `TINYINT(1)` |
| Datum / Uhrzeit / Zeitstempel | `DATE` / `TIME` / `DATETIME`, `TIMESTAMP`, `DATETIME2`, `DATETIMEOFFSET` |
| UUID | `UUID`, `UNIQUEIDENTIFIER` |
| JSON | `JSON`, `JSONB`, `STRUCT`, Arrays |
| Langtext | `TEXT`, `CLOB`, `XML`, `NVARCHAR(MAX)` |
| Zeichenkette | `CHAR`, `VARCHAR`, `STRING`, `ENUM` — und mit Hinweis im Review Binär-, Geo- und Intervalltypen sowie alles Unbekannte |

Vom Namen einer Tabelle zählen die letzten beiden Teile als Schema und Name
(`projekt.dataset.tabelle` → `dataset.tabelle`). Fremdschlüssel werden gegen
die Tabellen des Skripts und dann gegen die des Workspace aufgelöst; ein
`REFERENCES t` ohne Spalte meint den Primärschlüssel von `t`. Bei einem
**Fremdschlüssel über mehrere Spalten** wird die erste Spalte der echte
Fremdschlüssel, die übrigen übernehmen über den Generator „Wert des
verknüpften Datensatzes“ die Werte genau des Datensatzes, auf den sie zeigt —
unabhängig gezogen ergäben sie Kombinationen, die es in der Zieltabelle nicht
gibt.

Im Explorer genügt **Datenschmiede → Tabellen importieren…** auf einer
`.sql`-Datei.

### BigQuery

Die Erweiterung verbindet sich **nicht** mit BigQuery: sie kennt keine
Zugangsdaten und baut keine Verbindung auf. Gelesen wird eine Datei, die Sie
selbst exportieren:

1. **„Datenschmiede: BigQuery-Schemaabfrage kopieren“** fragt nach dem
   Dataset (`dataset` oder `projekt.dataset`) und legt eine Abfrage auf
   `INFORMATION_SCHEMA.TABLES` in die Zwischenablage — auf Wunsch mit den
   Zeilenanzahlen aus `__TABLES__`.
2. Die Abfrage in der BigQuery-Konsole oder mit `bq query` ausführen und das
   Ergebnis als **CSV oder JSON speichern**.
3. **Tabellen importieren… → BigQuery-Schemaexport** öffnet die gespeicherte
   Datei.

Die Abfrage liefert je Tabelle deren `ddl` — die `CREATE TABLE`-Anweisung,
die BigQuery selbst dafür schreibt, mit Spalten, verschachtelten Typen,
Beschreibungen und (nicht erzwungenen) Primär- und Fremdschlüsseln. Auch ein
Export von `INFORMATION_SCHEMA.COLUMNS` oder `COLUMN_FIELD_PATHS` wird
gelesen; er enthält allerdings keine Schlüssel, worauf das Review hinweist.

**Verschachtelte und wiederholte Felder** (`STRUCT`, `ARRAY`) werden zu
flachen Spalten, benannt nach ihrem Pfad (`address.geo.lat` →
`address_geo_lat`); die Verschachtelung selbst steht als **JSON-Zielstruktur**
in der Tabelle. Eine solche Tabelle wird als **JSON Lines** geschrieben — in
genau der Form, in der BigQuery sie lädt; flache Tabellen als SQL-Skript im
BigQuery-Dialekt. Mit Zeilenanzahlen startet ein neues Projekt mit den echten
Mengen: der Anzahl je Tabelle und, für Tabellen an einem Fremdschlüssel, dem
Verhältnis zur Elterntabelle.

### Datendateien

**Kopfzeile**: je CSV-Datei eine Tabelle, benannt nach der Datei. Gelesen
werden nur die ersten 256 KB; aus den ersten 200 Zeilen werden die Typen
erraten (Zahlen mit Dezimalpunkt oder -komma, Datumsformate, Wahrheitswerte,
UUIDs, E-Mail-Adressen; Zahlen mit führender Null bleiben Zeichenketten).
Von den Werten wird **nichts** übernommen. Trennzeichen, Kodierung,
Dezimalzeichen und Datumsformat der Datei werden zur Ausgabe-Einstellung der
Tabelle, sodass die erzeugte Datei aussieht wie die Vorlage.

**Profil**: Python liest die gewählten Dateien auf diesem Rechner vollständig
(sehr große in einer Stichprobe) und zählt. Vorher wird gefragt, welche
Dateien gelesen werden; gesendet wird nichts. Aus dem Ergebnis werden:

- Typ, **Leer-Anteil** und **Eindeutigkeit** je Spalte
- **Wertebereiche** von Zahlen und Datumswerten als Generator — nach außen
  gerundet (zwei signifikante Stellen, ganze Monate), damit der kleinste und
  der größte Wert der Datei nicht als solche in der Tabelle stehen;
  normalverteilte Zahlen bekommen die Normalverteilung
- **laufende Nummern** mit ihrem Muster (`K-000001` → `K-######`)
- **Fremdschlüssel-Kandidaten**: Spalten, deren Werte (fast) vollständig in
  einer eindeutigen Spalte einer anderen Datei vorkommen, samt der Anzahl
  Kindsätze je Elternsatz; eingeschaltet sind nur die deutlichen
  (≥ 99 % und passende Namen)
- **Wertelisten** für Spalten mit wenigen verschiedenen Werten, als
  vorgeschlagene Nachschlageliste mit den Häufigkeiten als Gewichten

Wertelisten sind die einzige Stelle, an der **echte Werte** in den Workspace
gelangen können — deshalb sind sie im Review **ausgeschaltet**, bis sie
angenommen werden, zeigen dort ihre Werte und lassen sich zeilenweise
abwählen. Vorgeschlagen werden sie nur für Spalten mit höchstens 50
verschiedenen, sich wiederholenden Werten; seltene Werte (unter fünf
Vorkommen, in Dateien mit weniger als 100 Zeilen unter zwei) werden nicht
aufgeführt, freie Texte, E-Mail-Adressen und eindeutige Spalten nie. Die Regeln stehen im Skript
[`python/profile_data.py`](python/profile_data.py), das nichts anderes
ausgibt als Zählungen, Anteile, Längen und diese Listen.

## Tabellen (`.td`)

Jede `.td`-Datei beschreibt **eine Tabelle** und öffnet als Editor mit zwei
Tabs; die Dateitypen JSON, XML und feste Satzlänge bringen je einen dritten
mit (siehe [Zielstruktur](#zielstruktur-json--xml) und
[Satzaufbau](#satzaufbau-feste-satzlänge)).

**Übersicht**: **Schema**, **Name** und **Beschreibung** — Beschreibungen
unterstützen überall in der Extension Markdown (fett, kursiv, Code, Links,
Listen, Tabellen, Codeblöcke zwischen zwei Zeilen aus drei Backticks), werden
standardmäßig gerendert angezeigt und per Klick als Rohtext bearbeitet. Ein
Link mit relativem Ziel
(`[laender](../../lookups/laender.lkp)`) öffnet die Datei in ihrem Editor: das
Ziel wird relativ zur Datei mit der Beschreibung aufgelöst und muss im
Workspace liegen. Dazu die Karten **„Dateiname“** und **„Dateityp“**:

- **Dateiname** als Tag-Feld (an Power Automate angelehnt): fester Text
  frei editierbar, dynamische Teile als klickbare Tags — Datum/Uhrzeit,
  Zeitstempel, Schema, Tabellenname, Datensatzanzahl oder der Wert einer
  Spalte aus dem ersten generierten Datensatz (Menü **„Dynamischen Wert
  einfügen“**; Klick auf ein Tag entfernt es). Leer ergibt `schema_tabelle`
- **Dateityp** — **CSV**, **Excel (XLSX)**, **JSON**, **XML**, **feste
  Satzlänge**, **temporäre Tabelle** oder ein eigener **Dateigenerator**, je
  mit eigenen Einstellungen (die Dateiendung neben dem Dateinamen folgt der
  Auswahl):
  - **CSV**: Spaltentrenner, „jeden Wert in doppelte Anführungszeichen“,
    Dezimaltrenner, Datums-/Zeitstempelformat, Kopfzeile, Encoding,
    **Zeilenende** (LF, CRLF oder „wie das System“ — das gilt, solange
    nichts gewählt ist, und heißt: unter Windows CRLF, sonst LF), der
    **Text für leere Werte** (etwa `NULL` oder `\N`; ohne Angabe steht
    nichts) und die Schreibweise der **Wahrheitswerte** (`True`/`False`,
    `1`/`0`, `J`/`N` oder eigene). Ein leerer Wert steht immer **ohne
    Anführungszeichen** — auch wenn jeder Wert welche bekommt —, damit er
    sich von einem leeren Text `""` unterscheidet
  - **Excel**: **Blattname** (mit denselben `{…}`-Variablen wie der
    Dateiname), **Startzelle** der Tabelle (z. B. `B3`), Kopfzeile,
    Kopfzeile fixieren, Autofilter, Spaltenbreiten an den Inhalt anpassen,
    Datums-/Zeitstempelformat
  - **JSON**: Wurzel-Eigenschaft (leer = reines Array), Einrückung,
    **JSON Lines**, Nicht-ASCII maskieren, Datums-/Zeitstempelformat,
    Encoding; leere Werte stehen als `null` oder werden auf Wunsch samt
    ihrer Eigenschaft weggelassen
  - **XML**: Wurzel- und Datensatz-Element, Einrückung,
    `<?xml …?>`-Deklaration, Datums-/Zeitstempelformat, Encoding; leere
    Werte als leeres Element, gar nicht oder als `xsi:nil="true"`
  - **Feste Satzlänge**: Zeilenende (LF/CRLF), Dezimaltrenner, Kopfzeile,
    „zu lange Werte abschneiden“, Datums-/Zeitstempelformat, Encoding —
    der Satzaufbau selbst steht im eigenen Tab (siehe unten)
  - **SQL**: ein Skript mit `INSERT`-Anweisungen, auf Wunsch davor
    `CREATE TABLE` (oder `DROP` und `CREATE`). Die **Datenbank** bestimmt,
    wie Namen und Texte gequotet, Wahrheits- und Datumswerte geschrieben
    und die Datentypen genannt werden: neutrales Standard-SQL, **BigQuery**,
    **PostgreSQL**, **SQL Server** oder **MySQL/MariaDB**. Dazu der
    Tabellenname im Skript (Vorlage mit denselben `{…}`-Variablen wie der
    Dateiname, Punkte trennen Schema und Tabelle), Datensätze je `INSERT`
    (ohne Angabe passend zur Datenbank), Transaktion, Zeilenende,
    Encoding. Die Werte stehen typgerecht im Skript, leere als `NULL`
  - **Parquet**: jede Spalte in ihrem Datentyp — ein Datum als Datum, eine
    Ganzzahl als Ganzzahl, leere Werte als leer. Einstellbar sind die
    Kompression (Snappy, Zstandard, Gzip, keine), die Auflösung der
    Zeitstempel und die Nachkommastellen von `decimal`-Spalten: mit einer
    Zahl werden sie als exakte Dezimalzahlen geschrieben (wie eine
    `NUMERIC`-Spalte sie lädt), sonst als Gleitkommazahlen
  - **Temporäre Tabelle**: die Datensätze entstehen wie gewohnt — andere
    Tabellen können sie über Fremdschlüssel referenzieren, Generatoren sie
    lesen —, es wird aber **keine Datei** geschrieben
  - jeder **eigene Dateigenerator** (`.filegen`) des Workspace, der die
    Datei komplett selbst schreibt (siehe unten)

**Spalten**: ein Grid mit einer Zeile je Spalte — Name, Datentyp (`string`,
`integer`, `uuid`, `email`, …), Beschreibung (Markdown, einzeilig mit
Ellipsis), **PK**/**FK**-Checkboxen sowie der **Spaltengenerator** (siehe
unten). Zeilen lassen sich hinzufügen, verschieben und entfernen;
Spaltenbreiten passen sich dem Inhalt an und sind per Ziehgriff einstellbar
(geräteweit gemerkt). Das **Auge** in den Zeilenaktionen nimmt eine Spalte aus
der Ausgabedatei heraus: ihre Werte werden weiterhin generiert — als
Fremdschlüssel-Ziel, für andere Generatoren oder für den Dateinamen —, aber
nicht geschrieben (in der Datei `hidden = true`).

Das Häkchen **UQ** macht eine Spalte **eindeutig** (in der Datei
`unique = true`): jeder Wert kommt höchstens einmal vor. Der Lauf zieht
doppelte Werte gezielt neu — die übrigen bleiben, wie sie ohne das Häkchen
wären — und bricht mit einer klaren Meldung ab, wenn ein Generator nicht
genug verschiedene Werte hergibt (etwa `1 … 9` für zehn Datensätze):

- die **einzige Primärschlüssel-Spalte** einer Tabelle ist immer eindeutig,
  auch ohne Häkchen (es ist dort gesetzt und gesperrt); bisher hatte das
  PK-Häkchen auf die erzeugten Werte keinen Einfluss
- hat der Primärschlüssel **mehrere Spalten**, ist nur ihre **Kombination**
  eindeutig — der Fall einer Verknüpfungstabelle: dasselbe Paar kommt nicht
  zweimal vor, jede Spalte für sich wiederholt sich. Ein Hinweis über dem
  Grid sagt das
- eine **Nachschlageliste** gibt für eine eindeutige Spalte jede ihrer
  Zeilen höchstens einmal aus, ein eindeutiger **Fremdschlüssel** jeden
  Elternteil höchstens einmal (eine 1:1-Beziehung). Bestimmt dieser
  Fremdschlüssel die Datensatzanzahl, muss im Projekt `1` oder `0..1`
  stehen — alles darüber meldet die Problems-Ansicht
- nicht neu ziehen lässt sich, was aus anderen Spalten zusammengesetzt ist
  (Kombinieren): dort müssen die Quellen eindeutig sein

Die Spalte **Leer %** legt fest, bei wie viel Prozent der Datensätze eine
Spalte **keinen Wert** bekommt (NULL; in der Datei `null_percent = 10`). Der
Lauf leert genau diesen Anteil, nicht nur im Mittel — 10 % sind also auch in
der Vorschau mit 20 Datensätzen zwei leere Werte:

- geleert wird **zuletzt**: Spalten, die aus einer anderen abgeleitet sind
  (Kombinieren, `{spalte}`-Parameter, eigene Generatoren), sehen immer deren
  vollständige Werte
- ein **Fremdschlüssel** mit Leer-Anteil ist eine *optionale Beziehung*: der
  Datensatz hat dann keinen Elternteil, und alles, was er vom Elternteil
  übernähme (zeilentreue Werte über `ctx.related`, die gemeinsame Zeile einer
  Nachschlageliste), bleibt leer bzw. wird eigenständig gezogen
- **nicht möglich** ist ein Leer-Anteil für einen Primärschlüssel und für den
  Fremdschlüssel, der die Datensatzanzahl der Tabelle bestimmt — beides
  meldet die Problems-Ansicht
- Ganzzahlen und Wahrheitswerte bleiben neben leeren Werten, was sie sind
  (`1`, nicht `1.0`); wie ein leerer Wert in der Datei steht, bestimmt der
  Dateityp (siehe Karte „Dateityp“)

Ein Klick auf die **FK-Checkbox** öffnet den Dialog **„Referenzierte Tabelle
und Spalte“**: eine **Live-Suche** über alle Tabellen und Spalten des
Workspace und darunter der **Schema-Baum** — Namensräume (die
punktgetrennten Segmente des `schema`-Felds), darunter die Tabellen,
darunter deren Spalten. Ausgewählt wird eine **Spalte**, womit Ziel-Tabelle
und Ziel-Spalte in einem Schritt feststehen. Bricht man ab, ohne ein Ziel zu
wählen, wird die Checkbox wieder abgewählt. Geändert wird die Beziehung
später über den **Stift in den Zeilenaktionen**, und der
Fremdschlüssel-Generator zeigt das Ziel in seiner Anzeige
(`Fremdschlüssel → shop.core.customers.id`).

#### Bedingungen: nur bestimmte Datensätze referenzieren

Ein Fremdschlüssel zeigt normalerweise auf *irgendeinen* Datensatz der
referenzierten Tabelle. Steht die Beziehung, bietet derselbe Dialog darunter
den Abschnitt **„Bedingungen“**: eine oder mehrere Zeilen aus **Spalte der
referenzierten Tabelle**, **Vergleich** und **Wert**. Referenziert werden
dann nur die Datensätze, die **alle** Bedingungen erfüllen — eine Lieferung
nur zu Bestellungen mit `status in VERSANDT, GELIEFERT`, ein Vertrag nur zu
Kunden mit `aktiv = true` **und** `land = DE`. Die Bedingungen stehen in der
Anzeige des Generators dahinter
(`Fremdschlüssel → shop.sales.bestellungen.bestell_nr (status in VERSANDT, GELIEFERT)`)
und im ER-Diagramm im Tooltip des Pfeils.

| Vergleich | Bedeutung |
| :--- | :--- |
| `=`, `!=` | gleich bzw. ungleich dem Wert. Bleibt der Wert **leer**, heißt `=`: Datensätze **ohne** Wert in dieser Spalte, und `!=`: Datensätze **mit** einem Wert |
| `<`, `<=`, `>`, `>=` | kleiner bzw. größer — für Zahlen, Datums- und Zeitwerte, bei Texten alphabetisch |
| `in` | einer von mehreren Werten, durch Komma getrennt (`DE, AT, CH`); ein Komma im Wert selbst wird als `\,` geschrieben |

- Der Wert ist eine **Konstante** und wird so gelesen, wie die verglichene
  Spalte ihre Werte hält: als Zahl, als Wahrheitswert (`true`/`false`,
  `ja`/`nein`, `1`/`0`), als Datum oder Zeitpunkt — auch relativ zum Stichtag
  wie `today-90d` — oder als Uhrzeit, sonst als Text (Groß- und
  Kleinschreibung zählen). Passt er nicht zur Spalte (`abc` für eine Zahl),
  bricht der Lauf mit einer Meldung ab, die Spalte und Bedingung nennt
- Ein Datensatz **ohne Wert** in der verglichenen Spalte erfüllt keinen
  Vergleich außer `!=`
- Bestimmt der Fremdschlüssel die **Datensatzanzahl** der Tabelle (der erste
  auf eine andere Tabelle), bekommen auch nur die passenden Elternsätze
  Kind-Datensätze: Die Kardinalität im Projekt gilt je *passendem*
  Datensatz. Die Übersicht **Generierte Dateien** schätzt die Anzahl dann
  als Spanne ab `0` (bzw. ab dem, was die zusätzlichen Datensätze sicher
  ergeben, siehe unten) — wie viele Datensätze passen, weiß erst der Lauf
- Ein **eindeutiger** Fremdschlüssel verteilt sich auf die passenden
  Datensätze; reichen sie nicht für alle Datensätze, bricht der Lauf mit
  einer Meldung ab. Ein **Leer-Anteil** wirkt wie sonst obendrauf
- Erfüllt **kein** Datensatz die Bedingungen, bleibt die Spalte leer (bzw.
  die Tabelle ohne Datensätze), und das Protokoll des Laufs sagt es
- Verglichen wird mit den Spalten der referenzierten Tabelle, auch mit
  verborgenen. Fehlt eine davon, etwa nach einer Umbenennung von Hand,
  meldet es die Problems-Ansicht; eine Umbenennung über die Erweiterung
  zieht die Bedingung mit (siehe [Umbenennen und Verwendungen](#umbenennen-und-verwendungen))
- Wird die referenzierte **Tabelle** gewechselt oder die Beziehung entfernt,
  entfallen die Bedingungen — sie nennen Spalten der bisherigen Tabelle.
  Eine andere Spalte derselben Tabelle zu wählen behält sie

Im Beispiel zeigt das die Spalte `bestell_nr` der Tabelle
[`lieferungen`](samples/tables/sales/lieferungen.td).

##### Zusätzliche Datensätze: passende Elternsätze erzeugen

Bringt die referenzierte Tabelle von sich aus keine oder zu wenige passende
Datensätze hervor — ihre Statusliste kennt kein `aktiv`, die Kombination ist
selten —, hilft das Feld **„Zusätzliche Datensätze“** unter den Bedingungen:
So viele Datensätze, die **alle Bedingungen erfüllen**, erzeugt ein Lauf in
der referenzierten Tabelle — **immer, und zusätzlich** zu denen, die sie
ohnehin bekommt. Aus 2.000 Kunden und `25` werden 2.025, die letzten 25 mit
`status = aktiv` und `land = DE`. Die Anzeige des Generators nennt die
Anzahl hinter den Bedingungen (`… (status = aktiv, land = DE; +25)`).

- Die zusätzlichen Datensätze stehen **am Ende** der referenzierten Tabelle
  und sind Datensätze wie alle anderen: fortlaufend nummeriert, in ihrer
  Datei, von jedem Fremdschlüssel referenzierbar. Hängt an der Tabelle eine
  weitere, bekommen auch sie deren Kind-Datensätze
- Die Spalten, auf die die Bedingungen schauen, werden **passend gemacht**:
  bei `=` und `in` wird der Wert gesetzt (bei `in` zufällig einer der
  Werte), bei `!=`, `<`, `<=`, `>` und `>=` wird der Generator der Spalte
  für diese Datensätze erneut gezogen, bis der Wert passt. Liefert er nie
  einen passenden — ein fester Wert, ein Bereich neben der Bedingung —,
  bricht der Lauf mit einer Meldung ab
- Liest die Spalte aus einer **Nachschlageliste**, wird statt des Werts die
  passende **Zeile** gewählt: Was der Datensatz sonst aus dieser Liste
  liest, passt weiter dazu (Status und „abgeschlossen“ aus derselben Zeile)
- Spalten, die aus der gesetzten abgeleitet sind (Kombinieren,
  `{spalte}`-Parameter, eigene Generatoren), sehen den gesetzten Wert, und
  ein **Leer-Anteil** der Spalte spart ihn aus. Muss die Spalte
  **eindeutig** sein, lässt sich derselbe Wert nicht mehrfach setzen — der
  Lauf bricht dann ab, statt Datensätze zu liefern, die nur angeblich passen
- Jeder Fremdschlüssel mit einer Anzahl bekommt **eigene** Datensätze, auch
  wenn mehrere auf dieselbe Tabelle zeigen. Die Anzahl zählt in der
  Übersicht **Generierte Dateien** und im ER-Diagramm bei der referenzierten
  Tabelle mit, `--scale` der Kommandozeile skaliert sie wie eine feste
  Datensatzanzahl, und die Vorschau erzeugt höchstens 20 davon
- **Nicht möglich** ist die Angabe für einen Verweis auf die eigene Tabelle
  (Hierarchie) und für eine Tabelle mit **führender Nachschlageliste** — sie
  hat genau einen Datensatz je Listenzeile. Beides meldet die
  Problems-Ansicht; ohne Bedingungen gibt es das Feld nicht

#### Hierarchien: Fremdschlüssel auf die eigene Tabelle

Im Dialog steht auch die eigene Tabelle zur Auswahl (als *diese Tabelle*
markiert, mit allen Spalten außer der Fremdschlüssel-Spalte selbst). Ein
solcher Verweis macht aus der Tabelle eine **Hierarchie** — Mitarbeiter und
ihre Vorgesetzten, Warengruppen und ihre Obergruppen, Kunden, die Kunden
werben:

- Jeder Datensatz verweist auf einen Datensatz **weiter oben** in der Datei.
  So entsteht nie ein Kreis, und eine Datei, die von oben nach unten geladen
  wird, findet den Elternsatz immer schon vor. Welcher frühere Datensatz es
  ist, wird gleichmäßig gezogen — das ergibt die Form echter Hierarchien:
  wenige oben, viele unten.
- **Leer %** der Spalte ist der Anteil der Datensätze **an der Spitze**, also
  ohne Elternsatz. Der erste Datensatz gehört immer dazu; ohne Leer-Anteil
  ist er die einzige Wurzel.
- **Maximale Tiefe** (das Feld erscheint im Dialog, sobald die eigene Tabelle
  referenziert ist) begrenzt die Anzahl der Ebenen; `1` heißt: niemand hat
  einen Elternsatz. Datensätze, die tiefer lägen, werden weiter oben
  eingehängt.
- Ist die Spalte **eindeutig**, hat jeder Datensatz höchstens ein Kind — es
  entstehen Ketten.
- **Bedingungen** (siehe oben) schränken ein, wer Elternsatz sein kann — nur
  Mitarbeiter mit `rolle = Leitung` haben Unterstellte. Verglichen wird mit
  den übrigen Spalten der eigenen Tabelle; Datensätze, zu denen es weiter
  oben keinen passenden gibt, stehen an der Spitze.
- An der **Anzahl** der Datensätze ändert der Verweis nichts: die Tabelle
  bleibt eine mit eigener Anzahl im Projekt (bzw. hängt weiter an ihrem
  ersten Fremdschlüssel auf eine *andere* Tabelle). Im ER-Diagramm erscheint
  er als Schleife an der Tabelle.

Im Beispiel zeigt das die Spalte `geworben_von` der Tabelle
[`kunden`](samples/tables/core/kunden.td).

#### Gegenseitige Referenzen: nachträglich füllen

Zwei Tabellen können **aufeinander** zeigen — ein Konto hat einen Inhaber
(`konten.inhaber → kunden`), und der Kunde nennt sein Hauptkonto
(`kunden.hauptkonto → konten`). Keine der beiden kann dann zuerst fertig
sein. Das löst der Haken **„Nachträglich füllen“** im Fremdschlüssel-Dialog
(unter dem Ziel, für jeden Verweis auf eine *andere* Tabelle): Er gehört an
**einen** der beiden Fremdschlüssel und legt damit fest, welche Tabelle
vorangeht.

- Die Tabelle mit dem markierten Fremdschlüssel wird **zuerst** erzeugt,
  noch ohne diese Spalte; danach entsteht die andere, die auf sie zeigt, und
  zum Schluss wird die Spalte **nachgetragen** — im Beispiel: Kunden, Konten,
  dann das Hauptkonto jedes Kunden. Geschrieben wird die Datei der ersten
  Tabelle erst, wenn sie vollständig ist
- Ein solcher Fremdschlüssel **bestimmt nie die Datensatzanzahl** seiner
  Tabelle: Sie bleibt eine mit eigener Anzahl im Projekt (bzw. hängt an
  ihrem ersten *nicht* markierten Fremdschlüssel)
- Mit ihm warten alle Spalten, die aus ihm **abgeleitet** sind (Kombinieren,
  `{spalte}`-Parameter, Generatoren, die über ihn lesen). Die übrigen
  Spalten der Tabelle stehen der anderen Tabelle schon zur Verfügung — nur
  die nachgetragenen nicht: Wer sie von dort aus lesen will, bekommt eine
  Meldung des Laufs
- Bedingungen, **Leer %**, **Eindeutig** und „Zusätzliche Datensätze“ gelten
  wie bei jedem Fremdschlüssel. Die Anzeige des Generators zeigt einen
  gestrichelten Pfeil (`Fremdschlüssel ⇢ bank.konten.id`), das ER-Diagramm
  eine gestrichelte Kante
- Ohne den Haken meldet die Problems-Ansicht den Kreis als **zyklische
  Referenz** und nennt die beteiligten Tabellen; an einem Verweis auf die
  eigene Tabelle (Hierarchie) hat er keine Wirkung, auch das wird gemeldet
- Im `load_order.sql` eines SQL-Laufs stört der Kreis nicht: Die
  Fremdschlüssel werden dort ohnehin erst nach allen Daten angelegt

Der Verweis sagt *irgendein* Konto — nicht eines des Kunden selbst. Wo es
auf bestimmte, zueinander passende Datensätze ankommt, legt eine
[Verknüpfungskette](#verknüpfungsketten-tdchain) sie fest.

Es gibt zwei Vorschauen, beide über denselben Python-Läufer wie der echte
Lauf und beide mit 20 Datensätzen inklusive aller referenzierten Tabellen:

- der **Vorschau-Knopf** in der Toolbar des Spalten-Tabs zeigt die **Werte**
  als Tabelle im Dialog
- der **Play-Knopf in der Editor-Titelleiste** (Befehl **„Datenschmiede:
  Datei-Vorschau“**, Tastenkürzel <kbd>Strg</kbd>+<kbd>F5</kbd>,
  an derselben Stelle wie der Run-Knopf des Projekt-Editors) erzeugt die
  **fertige Datei** — für *jeden* Dateityp,
  auch CSV — und öffnet sie als **schreibgeschützten Vorschau-Editor**,
  benannt nach der Tabelle (`schema.name`) mit der Endung der Datei, die der
  Lauf schreiben würde. Damit lässt sich das
  Ergebnis lesen, durchsuchen und kopieren wie jede andere Datei; geschrieben
  wird nichts, und beim Schließen fragt nichts nach dem Speichern. Excel und
  Parquet entfallen hier, da eine Binärdatei sich nicht als Text anzeigen
  lässt; ein SQL-Skript öffnet mit SQL-Hervorhebung

Derselbe Befehl funktioniert auch aus der Befehlspalette heraus, ohne dass
eine Tabelle offen ist: Er nimmt dann den Table Editor im Vordergrund — und
gibt es keinen, fragt er, welche `.td` des Workspace gemeint ist (bei genau
einer Tabelle entfällt die Frage) und zeigt je Eintrag den konfigurierten
Dateityp.

Beide Vorschauen brauchen kein Projekt: sie nutzen die in VS Code aktive
Python-Umgebung (3.10+).

Die Anzahl zu erzeugender Datensätze gehört bewusst **nicht** zur
Tabellendefinition, sondern wird je Testdatenprojekt festgelegt — außer bei
einer führenden Nachschlageliste (siehe unten).

### Führende Nachschlageliste

Im Übersicht-Tab lässt sich eine **führende Nachschlageliste** auswählen.
Dann gilt für die Tabelle:

- sie bekommt **genau einen Datensatz je Zeile** der Liste — jede Zeile
  **genau einmal** und in Listenreihenfolge, nicht gezogen und nicht
  wiederholt
- die **Datensatzanzahl kommt aus der Liste**, nicht aus dem Projekt; im
  Projekt-Editor braucht die Tabelle deshalb kein Anzahl-Feld
- alle Nachschlage-Spalten dieser Tabelle lesen **dieselbe Listenzeile**,
  passen also innerhalb eines Datensatzes zusammen

Das ist der Weg, wenn eine **vorgegebene Liste von Schlüsseln** die
Grundlage bilden soll — Geschäftspartner-IDs, Mandanten, Filialen: die Liste
einmal pflegen, und alle abhängigen Tabellen hängen sich per Fremdschlüssel
daran. Da jede Zeile genau einmal vorkommt, bleibt die Schlüsselspalte ein
echter Primärschlüssel.

**Beispiel** — die drei Dateien zusammen zeigen das ganze Muster:

1. [`samples/lookups/warengruppen.lkp`](samples/lookups/warengruppen.lkp)
   gibt acht Warengruppen fest vor (`gruppe_id`, `bezeichnung`,
   `marge_prozent`)
2. [`samples/tables/core/warengruppen.td`](samples/tables/core/warengruppen.td)
   wählt diese Liste als führend und bekommt dadurch **genau acht
   Datensätze** — jede ID einmal, `bezeichnung` und `marge_prozent` immer
   aus derselben Listenzeile
3. [`samples/tables/core/produkte.td`](samples/tables/core/produkte.td)
   hängt per Fremdschlüssel daran; im Projekt bekommt sie eine Kardinalität
   *je Gruppe* (`40..80`) und erzeugt entsprechend viele Produkte pro ID

```
warengruppen.csv               produkte.csv  (Kardinalität 40..80)
WG-10  Elektronik              A-001000  WG-10  4000010000009
WG-20  Haushalt                A-001001  WG-10  4000010010008
WG-30  Sport & Outdoor         A-001002  WG-10  4000010020007
…      (8 Zeilen)              A-001003  WG-20  4000010030006
                               …         (320..640 Zeilen)
```

`bezeichnung` und `einzelpreis` in den Bestellpositionen kommen
**zeilentreu** vom referenzierten Produkt — `einzelpreis` über den
eingebauten Generator **Related Value**, `bezeichnung` über den eigenen
Generator `elternwert` (intern `ctx.related`) —, sie passen also immer zur
`artikel_nr` daneben.

### Zielstruktur (JSON / XML)

CSV und Excel schreiben die Spalten so, wie sie sind. JSON und XML sind
dagegen **datensatzförmig** — die flach erzeugten Spalten müssen in eine
verschachtelte Form gebracht werden. Dafür erscheint bei diesen beiden
Dateitypen ein zusätzlicher Tab, benannt nach dem Dateityp:
**„JSON-Struktur“** bzw. **„XML-Struktur“**.

Er zeigt die Zielstruktur **eines** Datensatzes als eingerückten Baum —
Aufbau *und* Wertzuordnung in einem Grid, denn beides gehört zum selben
Knoten. Je Zeile: links Name, Art und (bei JSON) Werttyp, rechts — nur bei
Blättern — woraus der Wert kommt.

Jeder Knoten hat einen Namen und eine Art:

- **Objekt** — verschachtelt seine Kindknoten (JSON: `{ … }`, XML: ein
  Element mit Kindelementen)
- **Array** — schreibt **einen Eintrag je Kindknoten**. Ein Array-Eintrag
  hat keinen eigenen Namen, die Namen der Kinder werden also nicht
  verwendet: bei JSON entsteht `[ … ]`, bei XML ein **wiederholtes
  Element**, das den Namen des *Arrays* trägt:

  ```xml
  <!-- Array "Reference" mit zwei Kindern -->
  <Reference>ORD-000001/NL</Reference>
  <Reference>Andrzej Rosenow</Reference>
  ```

  Ist ein Kind selbst ein **Objekt**, wird daraus je Eintrag ein Element
  mit dem Array-Namen, gefüllt mit den Kindern des Objekts. Die Anzahl der
  Einträge ergibt sich aus der Anzahl der Kindknoten und ist damit für alle
  Datensätze gleich
- **Wert** — ein Blatt, das einen Wert bekommt; bei JSON zusätzlich mit
  **Werttyp** (automatisch, Text, Zahl, Ganzzahl, Wahrheitswert), bei XML
  entfällt der Typ, da XML nur Text kennt
- **Attribut** (nur XML) — hängt als Attribut am übergeordneten Element
- **Kind-Datensätze** — verschachtelt die Datensätze einer **anderen
  Tabelle**, die per Fremdschlüssel auf diese zeigen (siehe unten)

Die **Wertzuordnung** steht in denselben Zeilen: jedes Blatt wird entweder
aus einer **Spalte** der Tabelle gefüllt oder aus einem **festen Text**
(z. B. eine Währung oder eine Systemkennung, die gar nicht generiert wird).
Objekte und Arrays sind reiner Aufbau und lassen diese beiden Spalten leer.

#### Kind-Datensätze verschachteln

Eine Bestellung mit ihren Positionen, ein Kunde mit seinen Adressen: in JSON
und XML stehen abhängige Datensätze meist **in** ihrem Elternsatz und nicht
in einer Datei daneben. Dafür gibt es die Knotenart **Kind-Datensätze**. In
den beiden Spalten der Wertzuordnung stehen bei ihr

- die **Tabelle**, deren Datensätze verschachtelt werden — zur Auswahl stehen
  genau die Tabellen, die einen Fremdschlüssel auf diese haben —, und
- die **Fremdschlüssel-Spalte**, über die ihre Datensätze hierher gehören.

Die Knoten **unter** dem Kind-Datensätze-Knoten beschreiben *einen*
Kind-Datensatz; ihre Blätter werden aus den Spalten der **Kindtabelle**
gefüllt. Ohne solche Knoten wird je geschriebener Spalte der Kindtabelle ein
Wert geschrieben. Kind-Datensätze lassen sich weiter verschachteln (die
Pakete einer Position in der Position in der Bestellung).

```json
{
  "bestell_nr": "B-2026-00000001",
  "positionen": [
    { "pos": 1, "artikel_nr": "A-001303", "menge": 6 },
    { "pos": 2, "artikel_nr": "A-001373", "menge": 8 }
  ]
}
```

- JSON schreibt je Kind-Datensatz ein Objekt in eine Liste (ohne Kinder die
  leere Liste `[]`), XML je Kind-Datensatz ein Element mit dem Namen des
  Knotens.
- Die Kindtabelle wird wie gewohnt erzeugt und schreibt weiterhin ihre eigene
  Datei — wer die nicht braucht, stellt sie auf den Dateityp **temporäre
  Tabelle**.
- Datums- und Zeitwerte der Kind-Datensätze werden so formatiert wie die der
  Datei, in der sie stehen.
- Kinder entstehen nach ihren Eltern. Die Datei der Elterntabelle wird
  deshalb erst geschrieben, **sobald alle verschachtelten Tabellen erzeugt
  sind**; das Protokoll des Laufs sagt das dazu.
- Ein Projekt, das die Elterntabelle enthält, nimmt die verschachtelten
  Tabellen automatisch mit (im Tab **Tabellen** gesperrt, wie bei
  Fremdschlüsseln).
- Auch eigene **Dateigeneratoren mit Zielstruktur** bekommen die
  Kind-Datensätze über `ctx.as_json(df)` bzw. `ctx.as_xml(df)`.

Im Beispiel zeigt das die Tabelle
[`bestellungen`](samples/tables/sales/bestellungen.td): jede Bestellung
enthält ihre Positionen und ihre Lieferung.

Die Knöpfe **„Aus Spalten erzeugen“** und **„Struktur leeren“** erzeugen
bzw. verwerfen eine flache Struktur mit einem Blatt je Spalte. Ohne
festgelegte Struktur wird genau diese flache Form geschrieben — ein
Wechsel auf JSON/XML liefert also sofort brauchbare Ausgabe. Die **Datei-Vorschau** (Play-Knopf in der
Titelleiste) erzeugt 20 Datensätze und öffnet das fertige JSON- bzw.
XML-Dokument als schreibgeschützten Vorschau-Editor.

Der Dateityp entscheidet, welche Struktur gilt: JSON und XML halten ihre
eigene, sodass ein Wechsel zwischen beiden nichts überschreibt.

### Satzaufbau (feste Satzlänge)

Der Dateityp **Feste Satzlänge** schreibt eine Textdatei (`.txt`), in der
die Felder **ohne Trennzeichen** nebeneinander stehen — allein Reihenfolge
und Breite bestimmen, wo ein Wert beginnt und endet. Dafür erscheint der Tab
**„Satzaufbau“** mit einer Zeile je Feld:

- **Spalte** — welche Spalte das Feld füllt
- **Ab** — die Startposition (1-basiert, wie in Feldbeschreibungen üblich);
  sie ergibt sich aus den Breiten davor und wird nur angezeigt
- **Breite** — die feste Zeichenzahl des Felds
- **Ausrichtung** — links oder rechts (Beträge und Zähler typischerweise
  rechts)
- **Auffüllen** — Leerzeichen oder Null

Unter dem Grid steht die resultierende **Satzlänge**. Werte, die nicht in
ihr Feld passen, werden standardmäßig abgeschnitten (abschaltbar) —
andernfalls verschöbe ein zu langer Wert alle folgenden Felder, was ein
Fixed-Length-Leser gerade nicht verkraftet; bei rechtsbündigen Feldern
bleiben dabei die *hinteren* Zeichen stehen, damit einer Zahl nicht die
niedrigen Stellen fehlen. Auch hier zeigt die **Datei-Vorschau** (Play-Knopf in
der Titelleiste) 20 Sätze genau so, wie der Lauf sie schreiben würde — die
beste Kontrolle dafür, ob die Spalten wirklich untereinander stehen.

### Eigene Dateigeneratoren (`.filegen`)

Reichen die eingebauten Dateitypen nicht — ein CSV hinter einem Block
Kopfzeilen, ein Report mit Fußzeile, ein proprietäres Layout —, schreibt ein
**Dateigenerator** die Datei komplett selbst. Wo ein `.tdgen` die Werte
*einer Spalte* erzeugt, erzeugt ein `.filegen` die *ganze Datei*: nach dem
Generieren bekommt seine `write`-Methode den fertigen DataFrame und gibt den
Dateiinhalt zurück.

Eine `.filegen`-Datei öffnet — wie ein `.tdgen` — als **Notebook** mit einem
persistenten Python-Prozess:

- **Kopfzelle** (Markdown): Name und Beschreibung
- **Einstellungen**: `extension` (die geschriebene Dateiendung) und
  `structure` — `"none"`, `"json"` oder `"xml"`. Bei `json`/`xml` bekommt
  jede Tabelle, die diesen Generator verwendet, den passenden Struktur-Tab,
  und `ctx.as_json(df)`/`ctx.as_xml(df)` liefern genau diese Struktur fertig
  gerendert
- **`parameters()`-Zelle**: die Parameter des Dateigenerators, beschrieben
  wie die eines `.tdgen` (siehe [Parameterdefinition](#parameterdefinition)).
  Ihre Werte setzt jede Tabelle für sich, im Code kommen sie als
  `ctx.params` an
- **Testwerte**: eine freie Zelle, die ein kleines `df` für den Testlauf baut
  — und, wo der Generator Parameter hat, deren Testwerte als `params = {…}`
- **write**: die eine Pflichtmethode. Rückgabe `str` (mit dem Encoding der
  Tabelle geschrieben) oder `bytes` (unverändert geschrieben — so kommt z. B.
  eine Excel-Mappe heraus)

Der `ctx` bietet die eingebauten Schreiber als fertige Renderings an, damit
ein Generator, der die Datensätze nur *umhüllt*, sie nicht nachbauen muss:
`ctx.as_csv(df)`, `ctx.as_json(df)`, `ctx.as_xml(df)`, `ctx.as_fixed(df)`,
`ctx.as_excel(df)`, `ctx.as_sql()` und `ctx.as_parquet()` — dazu
`ctx.table_name`, `ctx.schema`, `ctx.label`, `ctx.records`, `ctx.file_name`,
`ctx.now`, `ctx.columns` und `ctx.log(…)`. Die beiden letzten Renderings
arbeiten ohne Argument auf den Datensätzen in ihren **Datentypen** (das `df`
der `write`-Methode enthält Datumswerte bereits als formatierten Text);
einzelne Einstellungen lassen sich überschreiben, etwa
`ctx.as_sql(dialect="postgres")`.

`ctx.params` enthält die Werte, die die Tabelle für die Parameter gesetzt
hat — ein dict mit dem Text je Parametername, `""` für einen leer
gelassenen. Sie gelten für die ganze Datei; ein `{spalte}` in einem Wert ist
hier deshalb einfacher Text und kein Verweis auf eine Spalte. Für Parameter,
die auf etwas verweisen, gibt es `ctx.lookup("liste", "spalte")` (die Werte
einer Nachschlageliste) und `ctx.table("label", "spalte")` (die erzeugten
Werte einer anderen Tabelle). Eine Tabelle, die über einen Parameter vom Typ
`table` genannt ist, gehört damit zum Lauf: Das Projekt nimmt sie
automatisch auf, und die Datei wird erst geschrieben, wenn es sie gibt —
gleich, welche der beiden zuerst erzeugt wird.

Im Notebook ruft das Ausführen der `write`-Zelle die Methode mit dem `df` der
Testwerte-Zelle auf und zeigt das Ergebnis darunter — gerendert wie im
echten Lauf, mit den Standardeinstellungen einer Tabelle.

In der Karte **„Dateityp“** der Tabelle erscheinen alle Dateigeneratoren des
Workspace unter **„Eigene Dateigeneratoren“**. Hat der gewählte Generator
Parameter, stehen sie direkt darunter — mit denselben Eingabefeldern wie im
Parameter-Dialog einer Spalte (Auswahllisten für Tabellen, Nachschlagelisten
und Spalten, Datumsfelder, feste Wertelisten) und denselben Prüfungen: Ein
fehlender Pflichtwert, eine Zahl, die keine ist, oder ein Verweis auf etwas,
das es nicht mehr gibt, steht als Hinweis an der Karte und in der
Problems-Ansicht. Ein Parameter vom Typ `own_column` bietet die Spalten an,
die in die Datei geschrieben werden. Die Werte stehen in der `.td`-Datei
als Block `[output.params]`; Umbenennen und „Verwendungen“ folgen ihnen wie
den Parametern einer Spalte. Die **Datei-Vorschau** (Play-Knopf in der
Titelleiste) ruft den Generator mit 20 Vorschau-Datensätzen auf und öffnet
die entstehende Datei, ohne etwas zu schreiben.

Beispiele unter [`samples/filegen/`](samples/filegen/): `csv_mit_kopfblock`
(CSV hinter einem Kopfblock; Kennung und Zeile der Kopfzeile sind Parameter,
die [`partnerexport`](samples/tables/export/partnerexport.td) setzt) und
`json_umschlag` (JSON-Struktur der Tabelle in einem Umschlag mit
Metadaten).

### Validierung (Problems-Ansicht)

Eine Workspace-weite Hintergrund-Prüfung validiert **alle** Datenschmiede-
Dateien — auch die, die in keinem Editor geöffnet sind — und trägt Probleme
mit Sprungziel in VS Codes **Problems-Ansicht** ein; die Editoren markieren
dieselben Probleme zusätzlich direkt am Feld. Gemeldet werden u. a.
fehlende oder nicht (mehr) existierende FK-Ziele, Tabellen, die eine
Tabelle eines Projekts braucht, die aber nicht zum Projekt gehören, fehlende/ungültige
Generator-Parameter, Referenzen auf umbenannte oder gelöschte
Tabellen/Spalten/Nachschlagelisten/Generatoren, zyklische Referenzen
(sofern nicht einer der beteiligten Fremdschlüssel nachträglich gefüllt
wird), Verknüpfungsketten, die nicht aufgehen, und Projekte, die eine Kette
auswählen, die es nicht (mehr) gibt, fehlende Gewichte, unbenannte oder nicht
zugeordnete Knoten der JSON-/XML-Zielstruktur, Python-Syntaxfehler in den Code-Zellen von `.tdgen`
und `.filegen`, ein Dateigenerator ohne Namen, mit unbekannter Struktur oder
leerer `write`-Methode sowie kaputtes TOML/CSV mit genauer Zeile/Spalte.

Auch **doppelte Namen** werden gemeldet, in jeder beteiligten Datei: zwei
Tabellen mit demselben `schema.name`, zwei Generatoren, Dateigeneratoren,
Nachschlagelisten oder Verknüpfungsketten gleichen Namens. Verweise laufen über den Namen und
können die Dateien nicht auseinanderhalten; bis das behoben ist, gilt überall
— in den Editoren wie im Lauf — die Datei, deren Pfad alphabetisch zuerst
kommt.

## Spaltengeneratoren

Jede Spalte kann einen **Generator** zugewiesen bekommen, der beim Lauf
ihre Werte erzeugt. Eingebaut sind (je einer pro Datei unter
[`src/generator/builtins/`](src/generator/builtins/); die Auswahlliste nennt
sie in beiden Sprachen mit diesen englischen Namen):

- **Default by Type**: der Standardwert je Datentyp — eine laufende Nummer
  für Ganzzahlen, UUID4, zufällige Datumswerte, allgemeine Texte, …
  Dieselben Werte erzeugt ein Lauf auch für eine Spalte ganz ohne Generator,
  wie sie jede neue Spalte zunächst ist; dann meldet die Problems-Ansicht
  aber, dass keiner gewählt ist — ausdrücklich gewählt, meldet sie nichts

**Zahlen**

- **Random Int** / **Random Float**: gleichverteilte Zahlen in [min, max]
- **Normal Distribution**: normalverteilte Zahlen um einen Mittelwert
  (`mean`, `stddev`) — viele Werte in der Mitte, wenige weit draußen. Mit
  `min`/`max` liegt kein Wert außerhalb; was außerhalb läge, wird neu
  gezogen statt auf die Grenze gesetzt, wo sich die Werte sonst stauen

**Datum und Uhrzeit**

- **Date Range** / **Timestamp Range** / **Time Range**: gleichverteilt
  zwischen `min` und `max`. Die Grenzen von Datum und Zeitstempel dürfen
  **relativ** sein: `today` oder `now`, auf Wunsch verschoben um Tage (`d`),
  Wochen (`w`), Monate (`m`), Jahre (`y`) oder Stunden (`h`) —
  `today-90d … today` sind die letzten neunzig Tage. Relativ heißt: zum
  Stichtag des Projekts, sonst zum Tag des Laufs. Im Dialog schaltet der
  Knopf neben dem Datumsfeld auf Texteingabe um. **Date Range** kann sich
  auf Montag bis Freitag beschränken
- **Date Offset**: ein Datum in zufälligem Abstand zu einer anderen
  Datumsspalte **desselben Datensatzes** — Lieferdatum ein bis fünf Tage
  nach dem Bestelldatum, mit negativem Abstand auch davor

**Kennungen und feste Werte**

- **Sequence**: laufende Nummer, auf Wunsch in ein Muster gesetzt
  (`K-######` ergibt `K-000001`, `K-000002`, …) und auf Wunsch **je Wert
  einer anderen Spalte neu beginnend** — mit dem Fremdschlüssel zur
  Bestellung ist das die Position 1, 2, 3 innerhalb jeder Bestellung
- **Pattern**: zufälliger Text fester Form — in der Maske steht `#` für
  eine Ziffer, `?` für einen Großbuchstaben, `*` für eines von beiden:
  `??-####` ergibt etwa `KX-4821`
- **Choice**: einer von wenigen festen Werten (`neu, bezahlt, versandt`),
  auf Wunsch gewichtet — für die Handvoll Werte, die keine eigene
  Nachschlageliste lohnen
- **Constant**: in jedem Datensatz derselbe Wert

**Realistische Werte und Listen**

- **Faker**: realistische Werte (Namen, Adressen, E-Mails, …) über das
  Python-Paket [faker](https://faker.readthedocs.io/), Provider und Locale
  als vordefinierte Auswahl
- **Lookup List** (Nachschlageliste): gewichtete Werte aus einer `.lkp`-Liste — alle
  Spalten, die aus derselben Liste ziehen, lesen je Datensatz **dieselbe
  Zeile** (z. B. `code` „DE“ und `currency` „EUR“), auch über
  FK-verbundene Tabellen hinweg

**Abgeleitet aus anderen Spalten und Tabellen**

- **Combine**: kombiniert die Werte anderer Spalten derselben Tabelle
  über eine Vorlage mit `{spaltenname}`-Platzhaltern
- **Related Value**: der Wert einer Spalte **genau des Datensatzes, auf den
  ein Fremdschlüssel zeigt** — der Preis des Produkts in der
  Bestellposition. Gelesen, nicht gezogen, passt also immer zum Schlüssel
  daneben; über mehrere Fremdschlüssel hintereinander geht es mit
  `ctx.related` in einem eigenen Generator
- **Foreign Key** (Fremdschlüssel; wird beim Anhaken der FK-Checkbox automatisch und
  fest zugewiesen): zieht Werte aus der referenzierten Spalte — mit
  **Bedingungen** nur aus den Datensätzen, die sie erfüllen, von denen ein
  Lauf auf Wunsch zusätzliche erzeugt; die erste
  FK-Spalte einer Tabelle bestimmt zusammen mit der Kardinalität des
  Projekts die Datensatzanzahl

Ohne Generator greift ein sinnvoller Standard je Datentyp (laufende Nummer,
UUID4, Zufallsdatum, …). Der **Stift** in den Zeilenaktionen am rechten Rand
öffnet einen Parameter-Dialog mit je Parametertyp passendem Eingabefeld; die
Zelle zeigt danach den Anzeige-Text der Konfiguration (z. B.
`Random Int: 1 … 100`). Die Aktionsspalte bleibt beim seitlichen Scrollen
stehen, damit sie auch bei vielen Spalten erreichbar ist.

### Parameter aus anderen Spalten (`{spalte}`)

Ein Parameterwert muss kein fester Wert sein: Er darf **andere Spalten
derselben Tabelle** als `{spalte}` referenzieren und unterscheidet sich damit
**von Datensatz zu Datensatz**. Beim Lauf wird der Platzhalter je Datensatz
durch den Wert dieser Spalte ersetzt:

- Faker-Locale `de_{land}` — deutsche, österreichische und Schweizer Namen,
  passend zum Land des jeweiligen Datensatzes
- Random-Int-Obergrenze `{kreditrahmen}` — jede Zeile würfelt in ihrem eigenen
  Rahmen
- ein eigener Generator mit Parameter `{waehrung}`, der je Datensatz anders
  rechnet

Das funktioniert in **jedem freien Textparameter jedes Generators**, eingebaut
wie eigen — der Generator selbst muss nichts davon wissen: Der Lauf gruppiert
die Datensätze nach den aufgelösten Parameterwerten und ruft den Generator
einmal je Kombination mit ganz normalen Einzelwerten auf. Referenzierte Spalten
werden dadurch automatisch **vorher** erzeugt; zeigt ein Platzhalter auf eine
Spalte, die es nicht (mehr) gibt, meldet das die Problems-Ansicht.

**Beispiel** in [`samples/tables/core/kunden.td`](samples/tables/core/kunden.td):
Die verborgene Spalte `locale_code` zieht den Sprachcode aus derselben Zeile
der Liste [`laender`](samples/lookups/laender.lkp) wie `land`; die Spalte
`ansprechpartner` setzt ihn als `{locale_code}` in die Faker-Locale ein. Damit
heißen polnische Kunden polnisch und französische französisch — aus einer
einzigen Listenzeile je Datensatz.

Ausgenommen sind die Parameter, die keinen freien Text aufnehmen: die
Referenztypen (Tabelle, Nachschlageliste, Spalte) und Wahrheitswerte. Bei
Auswahllisten und Datumsfeldern schaltet der Knopf neben dem Feld auf freie
Texteingabe um. Je mehr **verschiedene** Werte die referenzierte Spalte hat,
desto mehr Generator-Aufrufe entstehen — bei sehr vielen weist das Protokoll
darauf hin.

## Nachschlagelisten (`.lkp`)

Eine Nachschlageliste ist eine gewichtete Wertetabelle (z. B. Länder mit
Währung und Verteilungs-Gewicht), aus der der Nachschlagelisten-Generator
und benutzerdefinierte Generatoren (`ctx.lookup`/`ctx.lookup_value`)
ziehen. Der Editor hat zwei Tabs:

- **Übersicht**: Name (darüber wird die Liste referenziert), Beschreibung
  (Markdown) und ein **Verteilungs-Diagramm** — ein Balken je Zeile,
  skaliert relativ zum größten Gewicht
- **Werte**: ein Grid mit beliebig vielen Wertespalten und der festen
  **Gewichtsspalte** am Ende. Spalten werden direkt über ihre Kopfzelle
  umbenannt; die Phantom-Kopfzelle **„+ Neue Spalte“** legt beim Tippen
  eine neue an. Die Gewichte sind frei (auch über 100 % in Summe) — die
  Summenzeile zeigt den Gesamtwert rein informativ; nur leere/ungültige
  Gewichte werden als Problem gemeldet

Werte müssen nicht getippt werden:

- **Einfügen aus Excel**: ein kopierter Zellblock lässt sich mit `Strg+V`
  direkt ins Grid einfügen. Er füllt die Liste ab der Zelle, in der der Cursor
  steht, nach rechts und unten und legt fehlende Zeilen und Spalten an; in
  eine Kopfzelle eingefügt, gilt seine erste Zeile als Spaltennamen. Eine
  letzte Spalte, die nur Zahlen (auch `25 %`) enthält und über die
  Wertespalten hinausreicht, landet in der Gewichtsspalte. **„Zeilen
  einfügen“** hängt den Inhalt der Zwischenablage ans Ende an.
- **„CSV importieren…“** übernimmt die Zeilen einer CSV-Datei (Trennzeichen
  und Kodierung werden erkannt) und fragt, ob die erste Zeile die Spaltennamen
  enthält und woher die Gewichte kommen: aus einer Spalte der Datei, gleich
  verteilt oder aus der **Häufigkeit** — dann wird jede unterschiedliche Zeile
  einmal übernommen, gewichtet danach, wie oft sie vorkommt. Hat die Liste
  schon Zeilen, werden sie ersetzt oder die neuen angehängt.
- **„Neue Nachschlageliste aus CSV…“** (Befehlspalette, Seitenleiste, im
  Explorer auf einer `.csv`) legt auf demselben Weg eine neue Liste an.

Gewichte werden dabei nie stillschweigend erfunden: eine leere Liste bekommt
beim Einfügen ohne Gewichte eine Gleichverteilung, Zählungen werden in
Prozentanteile umgerechnet — aber Zeilen, die ohne Gewicht an eine gewichtete
Liste angehängt werden, bleiben ohne Gewicht und sind als Problem markiert,
statt die Verteilung unbemerkt zu verschieben.

Auf der Festplatte ist eine `.lkp`-Datei einfaches CSV (Semikolon-getrennt,
quotiert, Gewichtsspalte als letzte Spalte); Name und Beschreibung stehen
in `#`-Kommentarzeilen am Dateianfang.

## Benutzerdefinierte Generatoren (`.tdgen`)

Eine `.tdgen`-Datei (TOML) öffnet als **echtes VS-Code-Notebook** mit
Monaco-Editoren je Zelle (Python-Highlighting, IntelliSense) und einem
**persistenten Python-Prozess je Notebook** als Kernel — Variablen, Importe
und Funktionen bleiben zwischen Zell-Ausführungen erhalten, wie in Jupyter.
Aufbau:

- **Markdown-Kopfzelle**: `# Name` plus Beschreibung
- **Einstellungen**: `display` — der Anzeige-Text einer Konfiguration in der
  Generator-Zelle des Table Editors, als Vorlage mit `{parameter}`-Platzhaltern
  (z. B. `display = "{min} … {max}"`; ein leerer Wert erscheint als `?`).
  Ohne Vorlage steht dort `Name (parameter: wert, …)`
- **`parameters()`-Zelle**: gibt die Parameterdefinitionen als
  Literal-Liste von dicts zurück (siehe
  [Parameterdefinition](#parameterdefinition)). Beim Speichern leitet der
  Serializer daraus die `[[parameters]]`-Blöcke der Datei ab — der Code
  selbst bleibt verbatim erhalten
- **Scratch-Zelle**: Testwerte (`params = {…}`, `n = 10`) und freie
  Experimente
- die vier **Methoden-Zellen** — das Ausführen definiert die Methode *und*
  ruft sie automatisch mit den aktuellen Testwerten auf, das Ergebnis
  erscheint nativ unter der Zelle:
  - `def generate(params, n, ctx) -> pandas.Series` (Pflicht): erzeugt die
    Werte. Für eine Tabelle **ohne Datensätze** ruft ein Lauf sie nicht
    auf — der Code muss mit leeren Spalten nicht umgehen können
  - `def parse_params(params)` (optional): wandelt die String-Parameter in
    typisierte Werte
  - `def display_value(params)` (optional): kompakte einzeilige
    Zusammenfassung einer Konfiguration — das Notebook zeigt sie beim
    Ausführen der Zelle; ein Lauf ruft sie nicht auf
  - `def validate(params)` (optional): eigene Prüfungen — Warnungen
    erscheinen an den konfigurierten Spalten in der Problems-Ansicht

Das `ctx`-Objekt bietet in `generate` u. a.: `rng` (numpy), `pd`/`np`,
`faker(locale)`, `column("name")` (Werte anderer Spalten derselben
Tabelle), `table("label", "spalte")` (Werte einer anderen Tabelle),
`related("fk_spalte", "spalte")` (zeilengenauer Join über eine FK-Spalte,
auch mehrstufig: `related("order_id.customer_id", "country")`),
`lookup("liste", "spalte")` (rohe Listenwerte), `lookup_value("liste",
"spalte")` (ein Wert je Datensatz aus der **konsistent gezogenen**
Listen-Zeile) und `log(...)` (schreibt ins Lauf-Protokoll).

Beispiele unter [`samples/generators/`](samples/generators/):
`laufende_nummer` (fortlaufende Kennungen wie `K-100000`, vektorisiert, mit
eigener `validate`-Prüfung), `ean13` (Prüfziffernrechnung über eine Spalte
derselben Tabelle via `own_column`), `iban_de` (gültige Prüfziffern nach
ISO 7064, Bankleitzahl zeilenkonsistent über `ctx.lookup_value`),
`fremdwert` (zufälliger Zug aus einer anderen Tabelle via `ctx.table`),
`elternwert` (zeilengenauer Join über eine FK-Kette via `ctx.related`, auch
mehrstufig), `positionssumme` (Aggregation `SUM(...) GROUP BY`) und
`wertklasse` (Klassifikation einer eigenen Spalte, mit selbst geschriebener
`parameters()`-Zelle, Anzeige-Vorlage, Beispieltexten und einer Grenze, die
die andere nicht übersteigen darf).

### Parameterdefinition

Eingebaute Generatoren, benutzerdefinierte Generatoren (`.tdgen`) und
Dateigeneratoren (`.filegen`) beschreiben ihre Parameter auf dieselbe Weise,
und der Table Editor baut daraus überall dieselben Eingabefelder und
Prüfungen — im Parameter-Dialog einer Spalte wie in der Karte „Dateityp“.
Ein Parameter ist ein dict mit diesen Schlüsseln (in der Datei ein Block
`[[parameters]]` mit denselben Namen):

| Schlüssel | Bedeutung |
| --- | --- |
| `name` | Name, unter dem der Wert im Code ankommt (Pflicht, eindeutig) |
| `type` | ein Spaltentyp (`string`, `integer`, `float`, `decimal`, `boolean`, `date`, `datetime`, `time`, …) oder ein Verweis: `lookup` (Nachschlageliste), `table` (Tabelle), `column` (Spalte der davor gewählten Tabelle oder Liste), `own_column` (Spalte der eigenen Tabelle). Ohne Angabe `string` |
| `description` | Erläuterung unter dem Eingabefeld (Markdown) |
| `choices` | feste Werteliste — aus dem Eingabefeld wird eine Auswahl |
| `required` | `True` für einen Pflichtparameter |
| `placeholder` | Beispieltext im leeren Eingabefeld |
| `at_most` | Name eines anderen Parameters, den dieser nicht übersteigen darf — `min` mit `"at_most": "max"`. Verglichen werden zwei feste Zahlen, Datums- oder Zeitwerte |

```python
return [
    {"name": "prefix", "type": "string", "required": True, "placeholder": "K-"},
    {"name": "stellen", "type": "string", "choices": ["4", "6", "8"]},
    {"name": "min", "type": "integer", "at_most": "max"},
    {"name": "max", "type": "integer"},
]
```

Ein unbekannter Datentyp, ein doppelter oder fehlender Name und ein
`at_most`, das keinen anderen Parameter der Datei nennt, erscheinen in der
Problems-Ansicht an der Generator-Datei.

## Verknüpfungsketten (`.tdchain`)

Zufällig erzeugte Daten enthalten selten genau die Konstellation, die ein
Test braucht: einen VIP-Kunden mit einem Depotkonto, das zugleich das
Hauptkonto eines Firmenkunden ist, der wiederum ein Kreditkonto hat. Eine
**Verknüpfungskette** beschreibt eine solche Folge Schritt für Schritt — in
einer eigenen Datei mit eigenem Editor. Ein
[Testdatenprojekt](#testdatenprojekte-tdproject) wählt sie im Tab
**„Ketten“** aus und legt fest, wie oft sie entsteht; sein Lauf erzeugt sie
dann **zusätzlich** zu den Datensätzen, die die Tabellen ohnehin bekommen.

Der Editor hat zwei Tabs. **Kette** enthält den **Namen**, eine Beschreibung
(Markdown) und die **Schritte**. Unter dem Namen wählen Projekte die Kette
aus; bleibt das Feld leer, gilt der Dateiname ohne Endung.

- Ein Schritt nennt eine **Tabelle** des Workspace und beliebig viele
  **Bedingungen** über deren Spalten — dieselben Vergleiche und Werte wie
  bei den [Bedingungen eines Fremdschlüssels](#bedingungen-nur-bestimmte-datensätze-referenzieren)
- Ab dem zweiten Schritt steht darüber **„verknüpft über“**: der
  Fremdschlüssel, der den Schritt mit dem davor verbindet. Zur Auswahl
  stehen die Fremdschlüssel zwischen den beiden Tabellen, in beiden
  Richtungen; gibt es genau einen, ist er schon gewählt
- Dieselbe Tabelle darf **mehrfach** vorkommen — Kunde → Konto → Kunde →
  Konto. Dafür müssen die beiden Tabellen aufeinander zeigen, einer der
  beiden Fremdschlüssel also
  [nachträglich gefüllt](#gegenseitige-referenzen-nachträglich-füllen) werden

**Diagramm** zeigt die Kette als Bild, gezeichnet wie das ER-Diagramm eines
Projekts: je Schritt ein Kasten, in der Reihenfolge der Schritte und mit
„Schritt n“ überschrieben — eine Tabelle, die zweimal vorkommt, steht also
zweimal da. Die Kanten sind die Fremdschlüssel der Verknüpfungen; die Kästen
zeigen die Schlüsselspalten und die Spalten, auf die eine Bedingung schaut,
mit der Bedingung daneben (`= VIP`). Ein Klick auf einen Kasten öffnet die
`.td`-Datei seiner Tabelle; Verschieben, Zoomen, **„Alle Spalten“** und
**SVG** arbeiten wie [dort](#testdatenprojekte-tdproject).

Ein Lauf erzeugt je Kette und Schritt **einen Datensatz**: Er erfüllt die
Bedingungen des Schritts, und der Fremdschlüssel der Verknüpfung zeigt genau
auf den Datensatz des Nachbarschritts derselben Kette. Aus `Anzahl = 5` im
Projekt und vier Schritten werden also fünf Ketten mit je vier Datensätzen.

- Die Spalten, auf die die Bedingungen schauen, werden **passend gemacht**
  wie bei den [zusätzlichen Datensätzen](#zusätzliche-datensätze-passende-elternsätze-erzeugen)
  eines Fremdschlüssels: gesetzt, neu gezogen oder als passende Zeile einer
  Nachschlageliste gewählt. Hat der Fremdschlüssel der Verknüpfung selbst
  Bedingungen, gelten sie für den Datensatz, auf den er zeigt, zusätzlich
- Die Datensätze eines Schritts stehen **am Ende** seiner Tabelle. Hängt die
  Tabelle über den Fremdschlüssel der Verknüpfung an der des Nachbarschritts
  (er bestimmt ihre Datensatzanzahl), ist der Datensatz stattdessen **einer
  der Kind-Datensätze**, die dessen Datensatz ohnehin bekommt — die
  Kardinalität im Projekt bleibt gewahrt. Braucht eine Kette mehr Kinder
  eines Datensatzes, als die Kardinalität erlaubt, bricht der Lauf mit einer
  Meldung ab
- Alle **übrigen** Spalten und Fremdschlüssel der Datensätze werden wie
  sonst erzeugt; ein **Leer-Anteil** spart die Verknüpfungen und die
  Bedingungsspalten aus, und ein **eindeutiger** Fremdschlüssel behält die
  Verknüpfungen der Ketten und verteilt die übrigen Datensätze um sie herum
- Am Ende **prüft** der Lauf jede Kette: Erfüllt ein Datensatz seine
  Bedingungen nicht oder zeigt eine Verknüpfung woandershin, bricht er ab,
  statt Daten zu liefern, die nur angeblich passen
- Die Datensätze zählen in der Übersicht **Generierte Dateien** und im
  ER-Diagramm des Projekts mit, das Protokoll des Laufs nennt sie je Kette
  und Schritt, und `--scale` der Kommandozeile skaliert die Anzahl wie eine
  feste Datensatzanzahl. Die Vorschau einer Tabelle kennt kein Projekt und
  damit keine Ketten
- **Nicht möglich** ist eine Verknüpfung über einen Verweis auf die eigene
  Tabelle (Hierarchie), ein Schritt in einer Tabelle mit **führender
  Nachschlageliste** und derselbe Fremdschlüssel für **beide** Nachbarn
  eines Schritts — er hat nur einen Wert. Das und alles, was nicht (mehr)
  zusammenpasst — eine Tabelle, die es nicht mehr gibt, eine umbenannte
  Spalte —, zeigt der Editor am Feld und die Problems-Ansicht an der Zeile
  des Schritts in der Kettendatei; ein Projekt, das eine solche Kette
  auswählt, meldet das an seinem Eintrag und läuft nicht

In der Datei stehen Tabellen und Spalten über ihre **Namen** (`schema.name`),
nicht über den Pfad; `link` nennt die Tabelle, die den Fremdschlüssel trägt,
und seine Spalte:

```toml
# Datenschmiede Verknüpfungskette
name = "VIP mit Depot und Firmenkredit"
description = ""

[[steps]]
table = "bank.kunden"
conditions = [
	{ column = "segment", operator = "=", value = "VIP" },
]

[[steps]]
table = "bank.konten"
link = { table = "bank.konten", column = "inhaber" }
conditions = [
	{ column = "art", operator = "=", value = "DEPOT" },
]

[[steps]]
table = "bank.kunden"
link = { table = "bank.kunden", column = "hauptkonto" }
conditions = [
	{ column = "segment", operator = "=", value = "FIRMA" },
]

[[steps]]
table = "bank.konten"
link = { table = "bank.konten", column = "inhaber" }
conditions = [
	{ column = "art", operator = "=", value = "KREDIT" },
]
```

Gelesen: ein VIP-Kunde; ein Depotkonto, dessen Inhaber er ist; ein
Firmenkunde, dessen Hauptkonto dieses Depot ist; ein Kreditkonto dieses
Firmenkunden.

Das Projekt nennt die Kette hinter seinen Tabellen nur noch beim Namen, mit
der Anzahl:

```toml
[[chains]]
name = "VIP mit Depot und Firmenkredit"
records = 5
```

Projekte aus der Zeit, als die Schritte noch in der Projektdatei standen
(`[[chains.steps]]`), bleiben lesbar: Der Projekt-Editor bietet beim Öffnen
und im Tab **„Ketten“** an, solche Ketten in eigene `.tdchain`-Dateien neben
dem Projekt zu verschieben. Bis dahin meldet die Problems-Ansicht sie, und
ein Lauf startet nicht.

## Testdatenprojekte (`.tdproject`)

Ein Testdatenprojekt bündelt eine Auswahl von Tabellen mit Datensatzanzahl
je Tabelle, verknüpftem Python-Interpreter und Ausgabeordner — die
Grundlage für den Generator-Lauf. Der Editor hat vier Tabs:

**Übersicht**: Name und Beschreibung, die Zeile für den verknüpften
**Python-Interpreter** (Status samt Version, **„Ändern…“**-Knopf), der
**Start-Knopf** des Laufs sowie:

- **Zusätzliche Python-Pakete**: Pfad zu einer `requirements.txt` mit den
  Paketen, die eigene Generatoren (`.tdgen`, `.filegen`) über
  `pandas`/`numpy` hinaus importieren — relativ zur Projektdatei oder
  absolut, wahlweise über einen Dateiauswahl-Dialog. **Vor** jedem Lauf wird
  der verknüpfte Interpreter dagegen geprüft (offline, über
  `importlib.metadata`); fehlt etwas, bricht der Lauf ab und bietet die
  Installation in einem sichtbaren Terminal an (`pip install -r …`) —
  installiert wird nichts von allein. Kommentare, `-r`-Verweise und
  URL-Einträge werden übersprungen, Versionsangaben, Extras und
  Umgebungsmarker (`paket[extra]>=1.0 ; python_version >= "3.10"`) versteht
  die Prüfung

- **Ausgabeordner** als Tag-Feld — fester Text (auch per
  Ordner-Auswahldialog) plus Variablen wie Datum, Uhrzeit, Zeitstempel und
  Projektname, z. B. `output/{project}_{datetime}`; leer gilt `output`.
  Relative Pfade beziehen sich auf den Ordner der Projektdatei; der
  Projektname ergibt immer genau einen Ordnernamen (ein `/` darin wird zu `_`)
- **Seed** und **Stichtag** — was einen Lauf wiederholbar macht:
  - Alle Zufallswerte leiten sich aus dem **Seed** ab (eine ganze Zahl).
    Dasselbe Projekt mit demselben Seed erzeugt wieder dieselben Datensätze;
    ohne Seed würfelt jeder Lauf einen eigenen
  - Der **Stichtag** (`2026-01-31`, auf Wunsch mit Uhrzeit) ist das „Heute“
    der erzeugten Daten: Datumswerte, die von jetzt aus zurückrechnen (etwa
    der Standard für `date`-Spalten, „die letzten 365 Tage“), rechnen
    stattdessen von dort. Leer gilt der Zeitpunkt des Laufs. Die Variablen
    für Datum und Uhrzeit in Datei- und Ordnernamen zeigen weiterhin den
    echten Laufzeitpunkt
  - Unter den Feldern steht, **womit der letzte Lauf lief** — auch dann, wenn
    Seed oder Stichtag gar nicht gesetzt waren. **„Beide übernehmen“** trägt
    die Werte ein, womit sich jeder Lauf nachträglich wiederholen lässt;
    dieselben Angaben stehen im Protokoll des Laufs
  - Jede Tabelle, jede Spalte und jede Ziehung aus einer Nachschlageliste hat
    ihren eigenen Zufallsstrom. Eine neue Tabelle oder Spalte lässt die
    Werte aller übrigen deshalb unverändert
  - In eigenen Generatoren wiederholen sich `ctx.rng`, `ctx.faker(…)` sowie
    `numpy.random` und `random`; `uuid.uuid4()` und die Systemzeit nicht.
    Über verschiedene Versionen von numpy, pandas oder Faker hinweg sind
    gleiche Werte nicht zugesagt
- die Übersicht **„Generierte Dateien“**: je ausgewählter Tabelle die
  Dateiname-Vorlage und die aus der Konfiguration **berechnete
  Datensatzanzahl** — bei referenzierten Tabellen die Kardinalität entlang
  der FK-Kette multipliziert (z. B. `100 × 1..3 → 100..300`) —, daneben unter
  **„Letzter Lauf“** die Anzahl, die der letzte Lauf wirklich erzeugt hat,
  mit einem Balken zum Größenvergleich

**Tabellen**: alle `.td`-Tabellen des Workspace als Baum-Tabelle,
gruppiert nach den **Punkt-getrennten Segmenten ihres `schema`-Felds**
(nicht nach Ordnerstruktur) — `ag.cor.sapbp` ergibt drei verschachtelte
Namensraum-Ebenen. Ein Suchfeld filtert live nach Name, Namensraum oder
Pfad; das Kontextmenü eines Namensraums bietet „Alle auswählen/abwählen“
und „Alle auf-/zuklappen“ für seinen Teilbaum. Jede Tabellenzeile hat:

- eine **Checkbox**: Auswählen nimmt alle über Fremdschlüssel und
  Generator-Referenzen (rekursiv) benötigten Tabellen automatisch mit auf;
  benötigte Tabellen lassen sich nicht abwählen, solange eine andere
  ausgewählte sie noch referenziert — so bleibt jede FK-Spalte im Projekt
  auflösbar. Bekommt eine Tabelle des Projekts später einen Verweis auf eine
  Tabelle, die nicht dazugehört, steht diese ohne Häkchen da, die
  Problems-Ansicht meldet es, und ein Lauf startet erst, wenn sie
  ausgewählt ist
- ein **Datensätze**-Feld, sobald sie ausgewählt ist: **primäre** Tabellen
  (ohne ausgehenden Fremdschlüssel) bekommen eine feste Gesamtanzahl
  (mit Tausendertrennzeichen angezeigt), **referenzierte** Tabellen die
  Anzahl **je Datensatz** der referenzierten Tabelle — als feste Zahl
  (`5`) oder Bereich (`1..3`)
- einen Knopf zum direkten **Öffnen** der `.td`-Datei

**Ketten**: die [Verknüpfungsketten](#verknüpfungsketten-tdchain) des
Workspace zum Auswählen — festgelegte Folgen zusammengehöriger Datensätze
über mehrere Tabellen, jede eine eigene `.tdchain`-Datei. Jede Zeile zeigt
den Namen der Kette, ihre Schritte auf einen Blick (`bank.kunden →
bank.konten → bank.kunden`) und ihren Pfad:

- ein **Haken** nimmt die Kette ins Projekt auf. Die Tabellen ihrer Schritte
  kommen dabei mit, soweit sie noch fehlen — samt allem, was sie über
  Fremdschlüssel und Generatoren brauchen; ihre Datensatzanzahl ist danach
  im Tab **Tabellen** einzutragen. Wird der Haken entfernt, bleiben die
  Tabellen im Projekt
- das Feld **Anzahl** daneben sagt, wie oft ein Lauf die Kette erzeugt
  (zunächst `1`); dieselbe Kette kann in mehreren Projekten stehen, je mit
  eigener Anzahl
- der Knopf der Zeile öffnet die Kette in ihrem Editor, **„Neue Kette…“**
  legt eine an
- was nicht passt — eine Kette, die es nicht mehr gibt, eine fehlende
  Anzahl, eine Tabelle der Kette, die nicht zum Projekt gehört, eine Kette
  mit eigenen Problemen —, steht an der Zeile und in der Problems-Ansicht
  und hält den Lauf an

**ER-Diagramm**: die ausgewählten Tabellen als Kästen mit ihren
Schlüsselspalten (Primär- und Fremdschlüssel) und den
Fremdschlüssel-Beziehungen als Kanten — automatisch angeordnet und rein
lesend. Jeder Kasten zeigt die berechnete Datensatzanzahl und nach einem Lauf
die des letzten Laufs; die Beziehung, die die Anzahl bestimmt, trägt ihre
Kardinalität. Ein Fremdschlüssel, der nachträglich gefüllt wird (siehe
[Gegenseitige Referenzen](#gegenseitige-referenzen-nachträglich-füllen)),
ist gestrichelt gezeichnet; die Tabelle, die zuerst entsteht, steht links.
Ein Klick auf einen Kasten öffnet die `.td`-Datei.

Die Ansicht zeigt zunächst das ganze Diagramm und lässt sich danach bewegen:

| Aktion | Maus | Tastatur |
| :--- | :--- | :--- |
| Verschieben | ziehen, oder Mausrad (mit Umschalt: seitwärts) | Pfeiltasten (mit Umschalt: größere Schritte) |
| Zoomen (10 % bis 300 %) | **Strg+Mausrad** bzw. Zwei-Finger-Zoom, an der Stelle des Zeigers; Knöpfe **−** und **+** | `+` und `-` |
| 100 % | Klick auf die Zoomstufe | `0` |
| Ganzes Diagramm einpassen | Knopf **Einpassen** | `F` |

**„Alle Spalten“** schaltet die Kästen von den Schlüsselspalten auf alle
Spalten um (ab 30 weiteren Spalten fasst eine Zeile „+n weitere“ den Rest
zusammen). **SVG** speichert das Diagramm in natürlicher Größe als
eigenständige SVG-Datei — mit den Farben des gerade eingestellten Themes fest
in der Datei, sodass sie in Browser, Wiki, Inkscape oder einer Präsentation
genauso aussieht wie im Editor.

### Python-Interpreter

Der Lauf braucht **Python 3.10 oder neuer** mit `pandas`/`numpy` (und
`faker` für den Faker-Generator, `openpyxl` für den Dateityp Excel,
`pyarrow` für Parquet).
Optional, aber bei großen Projekten empfohlen: **`duckdb`** als
Zwischenspeicher der fertigen Tabellen (siehe [Generator-Lauf](#generator-lauf)). Die Extension nutzt die offizielle API
der [Python-Extension](https://marketplace.visualstudio.com/items?itemName=ms-python.python)
(`ms-python.python`, als Abhängigkeit deklariert), statt selbst nach
Interpretern zu suchen:

- Öffnet man ein Projekt ohne verknüpften Interpreter, fragt die Extension
  aktiv danach; die Auswahl wird in der Projektdatei gespeichert
  (`python_path`/`python_id`) und beim Öffnen neu aufgelöst — inklusive
  Warnung, falls der Pfad nicht mehr existiert oder zu alt ist
- Auch direkt über **„Datenschmiede: Python-Interpreter auswählen…“**
  erreichbar
- Beim Aktivieren prüft die Extension einmal pro Sitzung, ob überhaupt
  eine Python-3.10+-Installation vorhanden ist, und verweist andernfalls
  auf [python.org](https://www.python.org/downloads/)

## Umbenennen und Verwendungen

Weil alles über Namen verknüpft ist, zieht eine Umbenennung Kreise: der
Fremdschlüssel einer anderen Tabelle, der Parameter eines Generators, ein
`{spalte}`-Platzhalter, ein Knoten der Zielstruktur. Die Erweiterung kennt
diese Stellen und folgt dem neuen Namen dorthin.

| Was | Wo der Name verwendet wird |
| :--- | :--- |
| **Tabelle** (`schema.name`) | Fremdschlüssel anderer Tabellen, Generator-Parameter vom Typ Tabelle, die Schritte und Verknüpfungen der Verknüpfungsketten |
| **Spalte** | Fremdschlüssel, die auf sie zeigen, und deren Bedingungen; Verknüpfungen und Bedingungen der Verknüpfungsketten; in der eigenen Tabelle: Parameter vom Typ „eigene Spalte“, `{spalte}`-Platzhalter, `{column:spalte}` in Datei-, Blatt- und Tabellennamen, Zielstruktur (JSON/XML), Satzaufbau |
| **Nachschlageliste** | Generator-Parameter vom Typ Liste (auch die eigener Generatoren), führende Nachschlageliste |
| **Spalte einer Liste** | die Spaltenauswahl der Generatoren, die aus der Liste lesen |
| **Generator / Dateigenerator** | `custom:<name>` als Generator einer Spalte bzw. als Dateityp einer Tabelle |
| **Verknüpfungskette** | die Projekte, die sie auswählen |

- **Im Editor umbenannt**: wird der Name einer Tabelle, einer Spalte, einer
  Liste, einer Listenspalte oder einer Kette geändert und das Feld verlassen, bietet eine
  Meldung an, die Verweise nachzuziehen („… heißt jetzt …, N Stellen in M
  Dateien“). Dasselbe geschieht, wenn ein Generator in seinem Notebook einen
  neuen Namen bekommt und gespeichert wird. Die Einstellung
  **`datenschmiede.updateReferencesOnRename`** legt fest, ob gefragt
  (`prompt`, Standard), immer (`always`) oder nie (`never`) nachgezogen wird.
- **„Umbenennen…“** (Kontextmenü der Seitenleiste, Explorer →
  Datenschmiede, Befehlspalette für den Editor im Vordergrund) benennt
  ausdrücklich um: die Tabelle, Liste oder Kette selbst oder eine Spalte der
  Tabelle bzw. Liste, samt aller Verweise in einem Schritt, den ein **Rückgängig** vollständig
  zurücknimmt. Ein Name, den es schon gibt, wird abgelehnt.
- **„Verwendungen anzeigen“** listet die Stellen auf; `Enter` öffnet die
  Datei im Editor, der Knopf der Zeile ihren Text an der Stelle. Namen, die
  nur im Python-Code eines Generators stehen (`ctx.table("…")`), erscheinen
  getrennt als *im Code genannt* — sie werden angezeigt, aber nie geändert.
- **„Löschen…“** in der Seitenleiste verschiebt eine Datei in den Papierkorb
  und sagt vorher, was sie noch verwendet — auch die Projekte, die eine
  Tabelle auflisten oder eine Kette auswählen.
- **Dateien verschieben**: Projekte führen ihre Tabellen über den Pfad. Wird
  eine `.td`-Datei (oder ein Ordner darüber) im Explorer umbenannt oder
  verschoben, werden die Pfade in den `.tdproject`-Dateien mitgeführt; VS
  Code fragt dabei selbst nach, ob die Erweiterung das tun darf.

Geändert werden nur Dateien, die so auf der Platte stehen, wie die Editoren
sie schreiben. Eine Datei mit handgeschriebenen Teilen (Kommentare, eigene
Anordnung) oder mit Syntaxfehlern bleibt unangetastet und wird in der Meldung
genannt; die Problems-Ansicht zeigt dann, was in ihr nicht mehr passt. Wird
im Editor umbenannt, sind die Namensänderung und das Nachziehen zwei
Rückgängig-Schritte.

## Generator-Lauf

Der **Run-Knopf** in der Editor-Titelleiste des Projekt-Editors (bzw. der
Start-Knopf im Übersicht-Tab, Befehl **„Datenschmiede: Testdaten
generieren“**, Tastenkürzel <kbd>Strg</kbd>+<kbd>F5</kbd>)
startet die Generierung
([`python/generate.py`](python/generate.py)). Ohne offenen Projekt-Editor
führt der Befehl **„Datenschmiede: Testdaten generieren (Projekt
auswählen)…“** zum selben Lauf — er fragt zuerst, welches `.tdproject` des
Workspace erzeugt werden soll (bei genau einem Projekt entfällt die Frage).
Ablauf des Laufs:

1. **Reihenfolge bestimmen**: Tabellen topologisch nach Fremdschlüssel-
   und Generator-Referenzen, innerhalb einer Tabelle Spalte für Spalte
   (abhängige Spalten nach ihren Quellen, Custom-Code zuletzt). Ein
   Fremdschlüssel, der nachträglich gefüllt wird, zählt dabei nicht: Seine
   Spalte entsteht, sobald die Tabelle existiert, auf die er zeigt
2. **Daten erzeugen**: vektorisiert über pandas/numpy; referenzierte
   Tabellen entstehen über die Kardinalität je Datensatz der
   referenzierten Tabelle, die treibende FK-Spalte gleich mit — bei einer
   führenden Nachschlageliste ergibt sich die Anzahl stattdessen aus der
   Liste (ein Datensatz je Zeile)
3. **Schreiben**: eine Datei je Tabelle im konfigurierten Dateityp (CSV,
   Excel, JSON, XML, SQL, Parquet, feste Satzlänge oder ein eigener
   Dateigenerator) in den aufgelösten Ausgabeordner des Projekts —
   temporäre Tabellen werden erzeugt, aber nicht geschrieben
4. **Ladeskript**: sobald mindestens eine Tabelle als SQL geschrieben
   wurde, entsteht zusätzlich `load_order.sql` (bei mehreren Datenbanken
   eines je Datenbank). Es nennt die Reihenfolge, in der die SQL-Dateien
   geladen werden — Eltern zuerst, wo die Datenbank es kennt als
   Einbindung (`\i`, `SOURCE`, `:r`) —, und fügt danach die
   **Fremdschlüssel** hinzu. Die Tabellen-Skripte selbst enthalten keine:
   so lassen sie sich in beliebiger Reihenfolge laden, und eine Tabelle
   darf sogar auf sich selbst verweisen. Ein Fremdschlüssel entsteht nur
   zwischen Tabellen, deren Skripte beide die Tabelle anlegen
   („Anlegen, dann füllen“ oder „Löschen, anlegen, dann füllen“) und ihre
   Schlüssel als Constraints schreiben, und nur auf eine Spalte, die
   Primärschlüssel oder eindeutig ist; alles andere steht als Kommentar im
   Skript, damit nichts stillschweigend fehlt

Dasselbe Kürzel gilt in beiden Editoren — es ist VS Codes gewohntes „Starten
ohne Debugging“ und startet hier immer das, worum es im gerade offenen Editor
geht: im Projekt den Lauf, in einer Tabelle die Datei-Vorschau. Es greift nur,
solange einer dieser beiden Editoren im Vordergrund ist; überall sonst behält
<kbd>Strg</kbd>+<kbd>F5</kbd> seine übliche Bedeutung. Umbelegen lässt es sich
wie jedes andere über **Datei → Einstellungen → Tastenkombinationen**.

Fertige Tabellen wandern dabei sofort aus dem Arbeitsspeicher in einen
**Zwischenspeicher**: Nur die Tabelle, die gerade erzeugt wird, liegt
vollständig im RAM; alles bereits Geschriebene wird spaltenweise
zurückgelesen, wenn eine spätere Tabelle es braucht (Fremdschlüssel-Ziehung,
`ctx.table`, `ctx.related`, zeilentreue Nachschlage-Ziehungen über FK-Grenzen).
Ist das Python-Paket **`duckdb`** installiert, liegt dieser Zwischenspeicher
in einer temporären DuckDB-Datenbank (nach dem Lauf gelöscht), sonst im
Arbeitsspeicher. Zusätzlich arbeitet der Lauf **kettenweise in die Tiefe**:
eine FK-Kette wird fertiggestellt, bevor die nächste beginnt, damit
Elterntabellen früh freigegeben werden können.

Gemessen an einem Projekt mit **50 Tabellen und 10 Mio. Datensätzen** senkt
das den Spitzenbedarf von **3.040 MB auf 633 MB** (mit `duckdb`; ohne das
Paket rund 550 MB bei diesem Zuschnitt, aber ohne Auslagern auf die
Festplatte, wenn eine einzelne Tabelle sehr groß wird).

`duckdb` **tauscht dabei Zeit gegen Speicher**, und wie viel, hängt davon ab,
wie oft auf bereits fertige Tabellen zurückgegriffen wird: Bei einem stark
verflochtenen Lastprojekt (200 Tabellen, 6.000 Spalten, 7,4 Mio. Datensätze,
über 750 Rückgriffe) sank der Spitzenbedarf von **3.490 MB auf 967 MB** —
bei **72 % mehr Laufzeit** (452 s → 777 s). Wer viel RAM und ein mäßig
verflochtenes Modell hat, ist ohne das Paket schneller; bei wenig RAM oder
sehr großen Einzeltabellen verhindert es, dass der Lauf am Speicher
scheitert. Ausführliche Messwerte samt Hochrechnung für andere Datenmengen
stehen im [Wiki unter „Performance“](https://github.com/E-Finance-Reply/datenschmiede/wiki/Performance).

Der Fortschritt erscheint als abbrechbare Benachrichtigung mit
Fortschrittsbalken; das vollständige Protokoll (Tabellen, Spalten,
`ctx.log`-Ausgaben, Python-Tracebacks) steht im Output-Channel
**„Datenschmiede“** — dort steht auch, welcher Zwischenspeicher verwendet
wird und mit welchem Seed und Stichtag der Lauf erzeugt hat. Fehlende Python-Pakete werden mit
Ein-Klick-Installation in einem sichtbaren Terminal gemeldet — der Dateityp
Excel braucht zusätzlich `openpyxl`, Parquet `pyarrow`; beide werden erst
beim Schreiben geladen.
Solange der Lauf eines Projekts läuft, startet kein zweiter für dasselbe
Projekt: ein weiterer Start meldet nur, dass bereits generiert wird.

## Kommandozeile

Ein Projekt lässt sich auch **ohne den Editor** erzeugen — in einem Terminal,
einem Skript oder einer Pipeline. Die Erweiterung bringt dafür `dist/cli.js`
mit: dieselben Dateien, derselbe Plan und derselbe Läufer wie beim Run-Knopf,
nur dass **Node.js** (ab Version 20) den Aufruf übernimmt statt VS Code.

```bash
node <Erweiterung>/dist/cli.js run webshop.tdproject
node <Erweiterung>/dist/cli.js validate .
```

Den fertigen Aufruf für ein Projekt legt **„Datenschmiede: Kommandozeile
kopieren“** in die Zwischenablage (Befehlspalette, Kontextmenü des Projekts in
Seitenleiste und Explorer) — samt dem Pfad der installierten Erweiterung, der
sich mit jeder Version ändert. Für eine Pipeline genügt die `.vsix` eines
Releases: sie ist ein ZIP-Archiv, entpackt liegt die Kommandozeile unter
`extension/dist/cli.js` und bringt alles mit, was sie braucht. In einem
ausgecheckten und gebauten Repository macht `npm link` daraus den Befehl
`datenschmiede`.

### `run <projekt.tdproject>`

Erzeugt die Dateien des Projekts und meldet Tabelle für Tabelle, was
entstanden ist.

| Option | Wirkung |
| --- | --- |
| `--root <Ordner>` | Workspace-Ordner: darauf beziehen sich die Tabellenpfade des Projekts, und darin werden Nachschlagelisten und Generatoren gesucht. Ohne die Option ist es der nächste Ordner oberhalb der Projektdatei, unter dem alle Tabellen des Projekts liegen |
| `--python <Pfad>` | Interpreter (Python ab 3.10). Ohne die Option: die Umgebungsvariable `DATENSCHMIEDE_PYTHON`, dann der im Projekt verknüpfte Interpreter, sofern es ihn auf diesem Rechner gibt, dann `python` bzw. `python3` aus dem Suchpfad |
| `--seed <Zahl>`, `--date <Datum>` | Seed und Stichtag dieses Laufs statt der im Projekt gesetzten |
| `--output <Ordner>` | Ausgabeordner statt des im Projekt gesetzten, relativ zum aktuellen Ordner; Variablen wie `{date}` gelten weiter |
| `--scale <Faktor>` | multipliziert die festen Datensatzanzahlen, auch die der zusätzlichen Datensätze und der Ketten — `0.1` für einen schnellen Probelauf, `10` für einen Lasttest. Anzahlen je referenziertem Datensatz (`1..3`) bleiben, sie wachsen über ihre Elterntabellen mit |
| `--check` | hält vor dem Erzeugen an: liest alles, baut den Plan, prüft Interpreter und Pakete und sagt, ob der Lauf starten kann |
| `--emit-plan <Datei>` | schreibt den Plan des Laufs als JSON (`-` für die Standardausgabe) und hält an — ganz ohne Python |
| `--json` | gibt den Fortschritt als JSON-Zeilen aus: die Ereignisse des Läufers, unverändert |

Fehlt ein Python-Paket — eines des Läufers oder eines aus der
Requirements-Datei des Projekts —, nennt der Aufruf den passenden
`pip install`-Befehl und endet; installiert wird nichts von selbst. Ein mit
<kbd>Strg</kbd>+<kbd>C</kbd> abgebrochener Lauf räumt seine temporären Dateien
auf.

### `validate [Ordner]`

Prüft alle Dateien des Ordners (ohne Angabe: des aktuellen) nach denselben
Regeln wie die Ansicht **Probleme** und gibt je Befund eine Zeile aus:

```text
tables/sales/positionen.td:64:1: Fehler [fk-table-not-found] Fremdschlüssel-Spalte „artikel_nr“ referenziert die Tabelle „shop.core.artikel“, die nicht gefunden wurde. …
```

| Option | Wirkung |
| --- | --- |
| `--python <Pfad>` | prüft mit diesem Interpreter auch den Code der Generatoren: die Syntax aller Methoden und die `validate`-Methode je Spalte. Ohne die Option entfallen diese beiden Prüfungen — der Editor hat immer einen Interpreter, eine Pipeline nicht unbedingt |
| `--strict` | Warnungen zählen als Probleme |
| `--json` | ein JSON-Dokument mit allen Befunden statt der Zeilen |

### Rückgabewerte und Sprache

| Wert | Bedeutung |
| --- | --- |
| `0` | fertig |
| `1` | das Erzeugen ist fehlgeschlagen (Fehler im Läufer oder in eigenem Code) |
| `2` | Probleme in den Dateien: das Projekt ist nicht lauffähig, oder `validate` hat Fehler gefunden |
| `3` | kein brauchbarer Interpreter, oder es fehlen Pakete |
| `4` | Datei oder Ordner nicht gefunden |
| `64` | falscher Aufruf |
| `130` | abgebrochen |

Die Meldungen erscheinen in der Sprache des Systems; `--lang de` bzw.
`--lang en` oder die Umgebungsvariable `DATENSCHMIEDE_LANG` legen sie fest.
`--help` listet alle Optionen, `--version` nennt die Version der Erweiterung.

## Dateiformat (`.td`)

```toml
# Datenschmiede Tabellendefinition
schema = "public"
name = "orders"
description = """
Beispieltabelle für Bestellungen.
"""

[output]
file_name = "{schema}_{table}_{date}"
format = "csv"

[output.csv]
delimiter = ";"
quote_all = true
decimal = "."
date_format = "%Y-%m-%d"
datetime_format = "%Y-%m-%d %H:%M:%S"
include_header = true
encoding = "utf-8"

[[columns]]
name = "id"
type = "uuid"
pk = true
fk = false
description = "Eindeutiger Primärschlüssel"

[[columns]]
name = "customer_id"
type = "uuid"
pk = false
fk = true
fk_table = "public.customers"
fk_column = "id"
fk_conditions = [
	{ column = "status", operator = "=", value = "aktiv" },
	{ column = "land", operator = "in", value = "DE, AT" },
]
fk_additional_records = 25
description = "Verweist auf einen aktiven Kunden aus Deutschland oder Österreich"
```

`fk_table`/`fk_column` werden nur bei `fk = true` geschrieben; `fk_table`
referenziert die logische Identität `schema.name`. Direkt darunter steht
`fk_deferred = true`, wo der Fremdschlüssel nachträglich gefüllt wird (siehe
[Gegenseitige Referenzen](#gegenseitige-referenzen-nachträglich-füllen)).
`fk_conditions` steht nur
dort, wo der Fremdschlüssel Bedingungen hat: je Bedingung eine Zeile mit der
Spalte der referenzierten Tabelle, dem Vergleich (`=`, `!=`, `<`, `<=`, `>`,
`>=`, `in`) und dem Wert als Text; `fk_additional_records` darunter nennt,
wie viele solche Datensätze ein Lauf in der referenzierten Tabelle zusätzlich
erzeugt, und fehlt, wo es keine sind. Ebenso stehen
`hidden = true`, `unique = true` und `null_percent = …` nur dort, wo sie gesetzt sind, und im
Block `[output.csv]` die Zeilen `line_ending`, `null_token` und
`bool_true`/`bool_false` nur, wenn sie vom Standard abweichen. Generator und
Parameter einer Spalte stehen als `generator = "…"` plus
`[columns.generator_params]` am Ende ihres Blocks; die Werte für die
Parameter eines eigenen Dateigenerators als `[output.params]` am Ende des
`[output]`-Teils, und nur, wo welche gesetzt sind. `.tdproject`, `.tdchain`,
`.tdgen` und `.filegen` sind ebenfalls TOML, `.lkp` ist CSV — alle Formate werden von
den Editoren in einem festen, git-diff-freundlichen Layout geschrieben.

Die Einstellungen eines Dateityps stehen in einem eigenen Block
(`[output.csv]`, `[output.xlsx]`, `[output.json]`, `[output.xml]`,
`[output.fixed]`, `[output.sql]`, `[output.parquet]`).
`[output.csv]` wird immer geschrieben; die übrigen nur, wenn der Dateityp
ausgewählt ist oder vom Standard abweicht — eine reine CSV-Tabelle bleibt
also so schlank wie bisher. Die JSON-/XML-Zielstruktur liegt als **flache**
Liste in Dokumentreihenfolge darunter; die Verschachtelung steckt in
`depth` (an der Wurzel weggelassen):

```toml
[output.xml]
root_element = "Orders"
record_element = "Order"
indent = 2
declaration = true
date_format = "%Y-%m-%d"
datetime_format = "%Y-%m-%dT%H:%M:%S"
encoding = "utf-8"

[[output.xml.nodes]]
name = "OrderId"
kind = "attribute"
value_type = "auto"
source_kind = "column"
source = "order_no"

[[output.xml.nodes]]
name = "Customer"
kind = "object"

[[output.xml.nodes]]
name = "Name"
kind = "value"
depth = 1
value_type = "auto"
source_kind = "column"
source = "customer_name"
```

Die Tiefe steht dort bewusst statt eines Namenspfads: **mehrere
Geschwister dürfen denselben Namen tragen** — ein Namenspfad könnte sie
nicht auseinanderhalten.

## Entwicklung

```bash
npm install
npm run watch          # esbuild im Watch-Modus
npm run check-types    # TypeScript-Typprüfung
npm test               # Tests des Extension-Hosts (node:test)
npm run test:py        # Tests des Python-Läufers (pytest)
npm run package        # Produktions-Build (dist/extension.js, dist/cli.js)
npm run vsix           # .vsix-Paket (ruft Typprüfung und Produktions-Build auf)
```

Die Tests des Extension-Hosts liegen als `<name>.test.ts` neben dem Code, den
sie prüfen, und decken alles ab, was ohne VS Code läuft (Lesen und Schreiben
der Dateiformate, Validierung, Generator-Definitionen, der Plan eines Laufs,
die Kommandozeile); jede Datei unter `samples/` muss dabei Lesen und Schreiben
unverändert überstehen. Die Tests des
Läufers liegen unter [`python/tests/`](python/tests/) und brauchen die Pakete
aus [`python/tests/requirements.txt`](python/tests/requirements.txt). Beide
laufen bei jedem Push und Pull Request im Workflow
[`.github/workflows/ci.yml`](.github/workflows/ci.yml), auf Linux und Windows
und mit Python 3.10 sowie der neuesten Version; dort prüft und erzeugt
außerdem die Kommandozeile die Beispielprojekte.

Anschließend in VS Code mit **F5** starten („Extension ausführen“) — öffnet
ein Extension Development Host-Fenster. Da die Extension `ms-python.python`
als `extensionDependencies` deklariert, muss diese im Extension Development
Host-Profil installiert sein (bei einem frischen Profil ggf. einmalig
manuell — die automatische Installation von `extensionDependencies` greift
nur beim regulären Marketplace-Install).

### Release

Ein Release entsteht über den Workflow
[`.github/workflows/release.yml`](.github/workflows/release.yml). Version in
`package.json` und Abschnitt in `CHANGELOG.md` setzen, committen, dann:

```bash
git tag v0.12.0        # muss zur Version in package.json passen
git push origin v0.12.0
```

Der Workflow lässt zuerst Typprüfung, Build und alle Tests laufen, baut dann
die `.vsix`, hängt sie an ein neues GitHub-Release und übernimmt den passenden
CHANGELOG-Abschnitt als Beschreibung. Angehängt wird die `.vsix` zweimal: mit
Version im Namen und als `datenschmiede-td.vsix`, auf die der feste
Download-Link unter [Installation](#installation) zeigt — das README muss
deshalb bei einem neuen Release nicht angepasst werden. Passt der Tag nicht zur Version in
`package.json`, bricht er ab.

Alternativ über die Weboberfläche: **Releases → Draft a new release → Choose
a tag**, dort den neuen Tag eintippen (**Create new tag: … on publish**) und
das Release veröffentlichen. Der Tag entsteht dabei erst beim Publish und
löst denselben Workflow aus; weil Release und Beschreibung dann schon
existieren, hängt er nur noch die `.vsix` an. Ein bereits vorhandener Tag
löst dagegen nichts aus — in dem Fall die `.vsix` manuell bauen und im
Release unter beiden Namen hochladen.

Ein manueller Start (**Actions → VSIX → Run workflow**) baut die `.vsix`
ebenfalls, legt sie aber nur als Workflow-Artefakt ab, ohne ein Release
anzulegen.
