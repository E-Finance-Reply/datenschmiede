# Datenschmiede Tabellendefinition
schema = "shop.sales"
name = "bestellungen"
description = """
**Herzstück der Beziehungen**: eine Bestellung gehört zu genau einem Kunden,
und im Projekt steht die Kardinalität `1..5` — also ein bis fünf Bestellungen
**je Kunde**. Aus 2.000 Kunden werden dadurch `2.000..10.000` Bestellungen;
das ER-Diagramm schreibt die Kardinalität an den Pfeil, die Übersicht
„Generierte Dateien“ zeigt die berechnete Spanne.

**Was hier zu sehen ist**

- `waehrung` zieht aus der Liste [`laender`](../../lookups/laender.lkp) —
  und zwar aus **derselben Zeile, die der Kunde gezogen hat**. Die
  Zeilenkonsistenz wirkt über den Fremdschlüssel hinweg: Zu einem Kunden mit
  `land` = `CH` steht hier `CHF`, ohne dass das irgendwo verdrahtet wäre
- `status`/`abgeschlossen` und `zahlart`/`zahlungsgebuehr` sind je zwei
  Spalten aus **einer** Listenzeile — Code und abgeleiteter Wert können
  dadurch nicht auseinanderlaufen
- `kunde_name` holt der Generator
  [`elternwert`](../../generators/elternwert.tdgen) über den Fremdschlüssel
  aus **genau dem** referenzierten Kundendatensatz — ein Join, kein Zufall
- `liefer_stadt` zieht der Generator
  [`fremdwert`](../../generators/fremdwert.tdgen) dagegen **zufällig** aus
  der temporären Tabelle [`shop.core.adressen`](../core/adressen.td): ein
  Wertevorrat ohne Beziehung
- drei Spalten zeigen eingebaute Generatoren, für die es früher ein eigenes
  Notebook gebraucht hätte: `bestelldatum` (**Date Range** mit den relativen
  Grenzen `today-1y … today` — relativ zum Stichtag des Projekts),
  `warenwert` (**Normal Distribution**: gehäuft um einen Mittelwert, ohne
  Werte außerhalb der Grenzen) und `rabatt_prozent` (**Choice**: eine
  Handvoll fester Werte mit Gewichten, ohne eigene Nachschlageliste)
- die Datei ist ein **JSON-Dokument mit Kind-Datensätzen**: jede Bestellung
  enthält ihre `positionen` und ihre `lieferungen` als Listen. Im Tab
  **JSON-Struktur** sind das zwei Knoten der Art *Kind-Datensätze* — sie
  nennen die Tabelle und die Fremdschlüssel-Spalte, über die deren
  Datensätze hierher gehören (`bestell_nr`), und darunter, wie ein
  Kind-Datensatz aussieht. Weil die Positionen erst nach den Bestellungen
  entstehen, wird diese Datei geschrieben, sobald beide Kindtabellen erzeugt
  sind; deren eigene CSV-Dateien gibt es weiterhin
- der Dateiname `bestellungen_{date}_{time}` zeigt zwei der eingebauten
  Variablen; im Übersicht-Tab stehen sie als Bausteine, nicht als roher Text
"""

[output]
file_name = "bestellungen_{date}_{time}"
format = "json"

[output.csv]
delimiter = ";"
quote_all = true
decimal = ","
date_format = "%d.%m.%Y"
datetime_format = "%d.%m.%Y %H:%M:%S"
include_header = true
encoding = "utf-8"

[output.json]
root_name = "bestellungen"
indent = 2
json_lines = false
ascii_only = false
date_format = "%Y-%m-%d"
datetime_format = "%Y-%m-%dT%H:%M:%S"
encoding = "utf-8"

[[output.json.nodes]]
name = "bestell_nr"
kind = "value"
value_type = "string"
source_kind = "column"
source = "bestell_nr"

[[output.json.nodes]]
name = "bestelldatum"
kind = "value"
value_type = "string"
source_kind = "column"
source = "bestelldatum"

[[output.json.nodes]]
name = "kunde"
kind = "object"

[[output.json.nodes]]
name = "nr"
kind = "value"
depth = 1
value_type = "string"
source_kind = "column"
source = "kunden_nr"

[[output.json.nodes]]
name = "name"
kind = "value"
depth = 1
value_type = "string"
source_kind = "column"
source = "kunde_name"

[[output.json.nodes]]
name = "liefer_stadt"
kind = "value"
depth = 1
value_type = "string"
source_kind = "column"
source = "liefer_stadt"

[[output.json.nodes]]
name = "zahlung"
kind = "object"

[[output.json.nodes]]
name = "art"
kind = "value"
depth = 1
value_type = "string"
source_kind = "column"
source = "zahlart"

[[output.json.nodes]]
name = "gebuehr"
kind = "value"
depth = 1
value_type = "number"
source_kind = "column"
source = "zahlungsgebuehr"

[[output.json.nodes]]
name = "waehrung"
kind = "value"
depth = 1
value_type = "string"
source_kind = "column"
source = "waehrung"

[[output.json.nodes]]
name = "status"
kind = "value"
value_type = "string"
source_kind = "column"
source = "status"

[[output.json.nodes]]
name = "abgeschlossen"
kind = "value"
value_type = "boolean"
source_kind = "column"
source = "abgeschlossen"

[[output.json.nodes]]
name = "betraege"
kind = "object"

[[output.json.nodes]]
name = "warenwert"
kind = "value"
depth = 1
value_type = "number"
source_kind = "column"
source = "warenwert"

[[output.json.nodes]]
name = "versandkosten"
kind = "value"
depth = 1
value_type = "number"
source_kind = "column"
source = "versandkosten"

[[output.json.nodes]]
name = "rabatt_prozent"
kind = "value"
depth = 1
value_type = "integer"
source_kind = "column"
source = "rabatt_prozent"

[[output.json.nodes]]
name = "positionen"
kind = "children"
table = "shop.sales.positionen"
via = "bestell_nr"

[[output.json.nodes]]
name = "pos"
kind = "value"
depth = 1
value_type = "integer"
source_kind = "column"
source = "pos"

[[output.json.nodes]]
name = "artikel_nr"
kind = "value"
depth = 1
value_type = "string"
source_kind = "column"
source = "artikel_nr"

[[output.json.nodes]]
name = "bezeichnung"
kind = "value"
depth = 1
value_type = "string"
source_kind = "column"
source = "bezeichnung"

[[output.json.nodes]]
name = "menge"
kind = "value"
depth = 1
value_type = "integer"
source_kind = "column"
source = "menge"

[[output.json.nodes]]
name = "einzelpreis"
kind = "value"
depth = 1
value_type = "number"
source_kind = "column"
source = "einzelpreis"

[[output.json.nodes]]
name = "lieferungen"
kind = "children"
table = "shop.sales.lieferungen"
via = "bestell_nr"

[[output.json.nodes]]
name = "liefer_nr"
kind = "value"
depth = 1
value_type = "string"
source_kind = "column"
source = "liefer_nr"

[[output.json.nodes]]
name = "versanddatum"
kind = "value"
depth = 1
value_type = "string"
source_kind = "column"
source = "versanddatum"

[[output.json.nodes]]
name = "zugestellt"
kind = "value"
depth = 1
value_type = "boolean"
source_kind = "column"
source = "zugestellt"

[[output.json.nodes]]
name = "kommentar"
kind = "value"
value_type = "string"
source_kind = "column"
source = "kommentar"

[[columns]]
name = "bestell_nr"
type = "string"
pk = true
fk = false
description = "Bestellnummer `B-2026-00000001` aufwärts — eigener Generator `laufende_nummer`"
generator = "custom:laufende_nummer"
[columns.generator_params]
prefix = "B-2026-"
start = "1"
stellen = "8"

[[columns]]
name = "kunden_nr"
type = "string"
pk = false
fk = true
fk_table = "shop.core.kunden"
fk_column = "kunden_nr"
description = "Besteller — **treibende** FK-Spalte: die Kardinalität `1..5` gilt je Kunde"

[[columns]]
name = "bestelldatum"
type = "date"
pk = false
fk = false
description = "Bestelldatum — eingebauter Generator **Date Range**: `today-1y … today`, also das letzte Jahr vor dem Stichtag des Projekts"
generator = "date-range"
[columns.generator_params]
min = "today-1y"
max = "today"

[[columns]]
name = "status"
type = "string"
pk = false
fk = false
description = "Bearbeitungsstand aus der Liste `bestellstatus`"
generator = "lookup"
[columns.generator_params]
list = "bestellstatus"
column = "code"

[[columns]]
name = "abgeschlossen"
type = "boolean"
pk = false
fk = false
description = "Kennzeichen aus **derselben Zeile** wie `status` — kann nicht widersprüchlich werden"
generator = "lookup"
[columns.generator_params]
list = "bestellstatus"
column = "abgeschlossen"

[[columns]]
name = "zahlart"
type = "string"
pk = false
fk = false
description = "Zahlungsart aus der Liste `zahlarten`"
generator = "lookup"
[columns.generator_params]
list = "zahlarten"
column = "code"

[[columns]]
name = "zahlungsgebuehr"
type = "decimal"
pk = false
fk = false
description = "Gebühr aus **derselben Zeile** wie `zahlart` — gehört fest zur Zahlungsart"
generator = "lookup"
[columns.generator_params]
list = "zahlarten"
column = "gebuehr"

[[columns]]
name = "waehrung"
type = "string"
pk = false
fk = false
description = "Währung aus der Liste `laender` — **dieselbe Zeile, die der Kunde gezogen hat**"
generator = "lookup"
[columns.generator_params]
list = "laender"
column = "waehrung"

[[columns]]
name = "kunde_name"
type = "string"
pk = false
fk = false
description = "Nachname **genau des** referenzierten Kunden — Generator `elternwert` über `kunden_nr`"
generator = "custom:elternwert"
[columns.generator_params]
fk_pfad = "kunden_nr"
spalte = "nachname"

[[columns]]
name = "liefer_stadt"
type = "string"
pk = false
fk = false
description = "Lieferort — **zufällig** aus der temporären Tabelle `shop.core.adressen`"
generator = "custom:fremdwert"
[columns.generator_params]
quelltabelle = "shop.core.adressen"
quellspalte = "stadt"

[[columns]]
name = "warenwert"
type = "decimal"
pk = false
fk = false
description = "Warenwert — **normalverteilt** um 180 (σ 120), begrenzt auf `9,90 … 2.400,00`: viele mittlere Bestellungen, wenige große"
generator = "normal"
[columns.generator_params]
mean = "180"
stddev = "120"
min = "9.9"
max = "2400"
decimals = "2"

[[columns]]
name = "versandkosten"
type = "decimal"
pk = false
fk = false
description = "Versandkosten — `0,00 … 12,90`"
generator = "random-float"
[columns.generator_params]
min = "0"
max = "12.9"
decimals = "2"

[[columns]]
name = "rabatt_prozent"
type = "integer"
pk = false
fk = false
description = "Gewährter Rabatt — Generator **Choice**: fünf feste Stufen mit Gewichten, die meisten Bestellungen ohne Rabatt"
generator = "choice"
[columns.generator_params]
values = "0, 5, 10, 15, 25"
weights = "60, 20, 10, 7, 3"

[[columns]]
name = "kommentar"
type = "text"
pk = false
fk = false
description = "Freitext des Kunden — Faker-Provider `sentence`"
generator = "faker"
[columns.generator_params]
provider = "sentence"
locale = "de_DE"
