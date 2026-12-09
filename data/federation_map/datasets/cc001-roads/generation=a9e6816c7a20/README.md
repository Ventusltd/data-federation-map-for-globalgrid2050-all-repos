# GridAtlas SatNav CC-001 intake contract

Pin this index by its Git commit and the SHA-256 of `manifest.json`.
Select the 2,048 m cells intersecting the projected area of interest. For each required CRS and tile easting `i`, resolve its JSON Lines column in the manifest and verify its byte count and SHA-256 before parsing. A column omitted from the manifest identifies an easting with no exported cells. The same applies to an absent northing `j` in an existing column. These omissions describe the export. No navigability inference follows.

Each column entry lists all parts of one cell in source part order. Resolve its repository from `repositories`, concatenate that repository's `prefix` with each relative part path, then fetch from the recorded Git commit and check every byte count and SHA-256 before decoding. Column paths are relative to the manifest directory. All JSON files use UTF-8.

`part-index.parquet` is an offline Zstandard metadata index with one row per part. Auxiliary rows have null cell and part indices. Auxiliary source evidence paths are also indexed in the manifest.

`kuiper-cells.parquet` has one row per exact geographical cell in CRS and numeric i/j order. The zero-based ordinal multiplied by 2,654,435,769 modulo 2³² gives a unique unsigned 32-bit slot. The slot is generation-scoped. Preserve CRS, i and j for geographical selection and retain original paths for payload resolution.

`source-evidence-ledger.json` records pinned upstream sources, exact claims, denominators, parser rules and observed scope. The exact-byte federation and Kuiper placement claims are separate from browser and navigation acceptance.

The export preserves original part data, entity identity and ordering. Four source objects remain quarantined, eight cells are known to be affected, and 193 member occurrences could not be mapped. Routing coverage, navigation readiness and passage rights remain unverified.

OpenStreetMap-derived data is © OpenStreetMap contributors, under the [Open Database License 1.0](https://opendatacommons.org/licenses/odbl/1-0/). [OpenStreetMap attribution](https://www.openstreetmap.org/copyright)

Source: Office for National Statistics licensed under the [Open Government Licence v3.0](https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/). Contains OS data © Crown copyright and database right 2025.
