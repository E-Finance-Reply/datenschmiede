# Datenschmiede Tabellendefinition
schema = "shop.export"
name = "artikelstamm"
description = """
**SQL-Skript** — statt einer Datendatei entsteht ein Skript, das die
Tabelle **anlegt und füllt**: `DROP TABLE`, `CREATE TABLE` mit den Typen der
gewählten Datenbank und dem Primärschlüssel, danach die `INSERT`-Anweisungen
in Blöcken.

**Was hier zu sehen ist**

- **Datenbank** steht auf **BigQuery**: Namen in Backticks, der ganze Pfad
  `shop.export.artikelstamm` als *ein* Bezeichner, Typen wie `INT64`,
  `STRING` und `NUMERIC`, der Primärschlüssel als `NOT ENFORCED` und 500
  Datensätze je `INSERT`. Ein Wechsel auf PostgreSQL, SQL Server, MySQL oder
  das neutrale Standard-SQL ändert all das mit — an den Spalten ändert sich
  nichts
- **Tabelle** steht auf „Löschen, anlegen, dann füllen“; mit „Nur füllen“
  entstünden allein die `INSERT`-Anweisungen für eine Tabelle, die es schon
  gibt
- die Werte stehen **typgerecht** im Skript: `DATE '2026-03-01'` statt eines
  Textes, `TRUE`/`FALSE`, Zahlen ohne Anführungszeichen — und `NULL`, wo
  `bemerkung` leer bleibt (**Leer %** steht dort auf 40)
- `ean` zeigt den Generator **Pattern** (dreizehn Ziffern), `kategorie` eine
  gewichtete **Choice**, `preis` eine **Normal Distribution**
- `geaendert_am` liegt per **Date Offset** null bis neunzig Tage **nach**
  `angelegt_am`
- neben dem Skript schreibt der Lauf **`load_order.sql`**: die Reihenfolge,
  in der mehrere SQL-Dateien geladen werden, und die Fremdschlüssel zwischen
  ihnen — hier, bei einer einzelnen Tabelle, nur die eine Zeile

Die **Datei-Vorschau** (Play-Knopf in der Titelleiste) zeigt das Skript für
20 Datensätze, mit SQL-Hervorhebung.
"""

[output]
file_name = "artikelstamm_{date}"
format = "sql"

[output.csv]
delimiter = ";"
quote_all = true
decimal = "."
date_format = "%Y-%m-%d"
datetime_format = "%Y-%m-%d %H:%M:%S"
include_header = true
encoding = "utf-8"

[output.sql]
dialect = "bigquery"
table_name = ""
create_table = "drop_create"
constraints = true
batch_size = 0
transaction = false
line_ending = "lf"
encoding = "utf-8"

[[columns]]
name = "artikel_id"
type = "integer"
pk = true
fk = false
description = "Laufende Nummer — Standard des Datentyps `integer`; als einzige Schlüsselspalte immer eindeutig"
generator = "default"

[[columns]]
name = "ean"
type = "string"
pk = false
fk = false
unique = true
description = "Dreizehnstellige Nummer — Generator **Pattern** mit der Maske `#############`; als **eindeutig** markiert"
generator = "pattern"
[columns.generator_params]
mask = "#############"

[[columns]]
name = "bezeichnung"
type = "string"
pk = false
fk = false
description = "Produktname — Faker-Provider `word`"
generator = "faker"
[columns.generator_params]
provider = "word"
locale = "de_DE"

[[columns]]
name = "kategorie"
type = "string"
pk = false
fk = false
description = "Warengruppe — Generator **Choice** mit Gewichten: Haushalt am häufigsten"
generator = "choice"
[columns.generator_params]
values = "Haushalt, Elektronik, Garten, Spielwaren"
weights = "40, 30, 20, 10"

[[columns]]
name = "preis"
type = "decimal"
pk = false
fk = false
description = "Verkaufspreis — **normalverteilt** um 40 (σ 25), nie unter 0,99"
generator = "normal"
[columns.generator_params]
mean = "40"
stddev = "25"
min = "0.99"
max = "999"
decimals = "2"

[[columns]]
name = "aktiv"
type = "boolean"
pk = false
fk = false
description = "Im Verkauf — steht als `TRUE`/`FALSE` im Skript"
generator = "choice"
[columns.generator_params]
values = "true, false"
weights = "85, 15"

[[columns]]
name = "angelegt_am"
type = "date"
pk = false
fk = false
description = "Aufnahme ins Sortiment — Generator **Date Range**, die letzten zwei Jahre"
generator = "date-range"
[columns.generator_params]
min = "today-2y"
max = "today-90d"

[[columns]]
name = "geaendert_am"
type = "date"
pk = false
fk = false
description = "Letzte Änderung — Generator **Date Offset**: null bis neunzig Tage nach `angelegt_am`"
generator = "date-offset"
[columns.generator_params]
base = "angelegt_am"
min = "0"
max = "90"
unit = "days"

[[columns]]
name = "bemerkung"
type = "text"
pk = false
fk = false
null_percent = 40
description = "Freitext — bei 40 % der Artikel leer: im Skript steht dort `NULL`"
generator = "faker"
[columns.generator_params]
provider = "sentence"
locale = "de_DE"
