# Datenschmiede Tabellendefinition
schema = "shop.export"
name = "messwerte"
description = """
**Parquet** — das spaltenweise Format der Datenplattformen. Anders als in
einer CSV-Datei behält jede Spalte ihren **Datentyp**: ein Zeitstempel ist
ein Zeitstempel und kein Text, eine Ganzzahl bleibt eine Ganzzahl, und ein
leerer Wert ist wirklich leer. Wer die Datei lädt — in BigQuery, Spark,
DuckDB oder pandas —, muss nichts erraten und nichts umwandeln.

**Was hier zu sehen ist**

- **Kompression** steht auf Zstandard, die **Auflösung der Zeitstempel**
  auf Mikrosekunden (das lesen die gängigen Lader; Nanosekunden nicht alle)
- **Nachkommastellen von decimal-Spalten** steht auf 2: `luftfeuchte` wird
  dadurch als **exakte Dezimalzahl** geschrieben, wie eine `NUMERIC`-Spalte
  sie erwartet. Leer gelassen, würde sie zur Gleitkommazahl
- `gemessen_am` nutzt **Timestamp Range** mit relativen Grenzen:
  `now-7d … now`, also die letzte Woche vor dem Stichtag bzw. dem Lauf
- `temperatur` und `luftfeuchte` sind **normalverteilt** — Messwerte
  streuen um einen Mittelwert, statt gleichmäßig über einen Bereich zu
  liegen
- `sensor` zeigt den Generator **Pattern** (`S-###`), `kommentar` bleibt bei
  80 % der Messungen leer

Parquet ist eine **Binärdatei**: Die Datei-Vorschau kann sie nicht zeigen,
die Werte-Vorschau im Spalten-Tab schon. Zum Schreiben braucht der Lauf das
Python-Paket `pyarrow` (steht in der `requirements.txt` der Beispiele).
"""

[output]
file_name = "messwerte_{date}"
format = "parquet"

[output.csv]
delimiter = ";"
quote_all = true
decimal = "."
date_format = "%Y-%m-%d"
datetime_format = "%Y-%m-%d %H:%M:%S"
include_header = true
encoding = "utf-8"

[output.parquet]
compression = "zstd"
timestamp_unit = "us"
decimal_scale = 2

[[columns]]
name = "messung_id"
type = "integer"
pk = true
fk = false
description = "Laufende Nummer — Standard des Datentyps `integer`"
generator = "default"

[[columns]]
name = "sensor"
type = "string"
pk = false
fk = false
description = "Kennung des Sensors — Generator **Pattern** mit der Maske `S-###`"
generator = "pattern"
[columns.generator_params]
mask = "S-###"

[[columns]]
name = "gemessen_am"
type = "datetime"
pk = false
fk = false
description = "Zeitpunkt der Messung — Generator **Timestamp Range**, die letzte Woche: `now-7d … now`"
generator = "datetime-range"
[columns.generator_params]
min = "now-7d"
max = "now"

[[columns]]
name = "temperatur"
type = "float"
pk = false
fk = false
description = "Temperatur in °C — **normalverteilt** um 21 (σ 3)"
generator = "normal"
[columns.generator_params]
mean = "21"
stddev = "3"
decimals = "1"

[[columns]]
name = "luftfeuchte"
type = "decimal"
pk = false
fk = false
description = "Relative Luftfeuchte in % — **normalverteilt** um 45 (σ 8), begrenzt auf 0 … 100; in der Datei eine exakte Dezimalzahl"
generator = "normal"
[columns.generator_params]
mean = "45"
stddev = "8"
min = "0"
max = "100"
decimals = "2"

[[columns]]
name = "gueltig"
type = "boolean"
pk = false
fk = false
description = "Messung plausibel — Generator **Choice**: 97 von 100"
generator = "choice"
[columns.generator_params]
values = "true, false"
weights = "97, 3"

[[columns]]
name = "kommentar"
type = "string"
pk = false
fk = false
null_percent = 80
description = "Anmerkung des Technikers — bei 80 % der Messungen leer"
generator = "faker"
[columns.generator_params]
provider = "sentence"
locale = "de_DE"
