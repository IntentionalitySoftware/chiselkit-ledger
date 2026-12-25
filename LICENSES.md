# License and dependency inventory

**No product dependencies or borrowed implementation.** This repository contains an original engine,
specification, examples and verification work, offered under the standard [MIT License](LICENSE),
copyright Intentionality Software. That grant covers this project's own work only. It changes no
third-party terms below, and nothing below is bundled here.

For any future core reuse require a pinned source, file-level review, full notices, enabled dependency
review and unmodified standard MIT or Apache-2.0 terms. Reject riders, ambiguity, GPL and AGPL in product code.
The entries below record screening evidence, not clearance to copy or distribute anything.

## Local verification only

The two `verify/*.lock` files pin every installed wheel and SHA-256 from PyPI for CPython 3.13 on
macOS arm64. No vendoring or redistribution. The environments are disjoint; the verification process
does not import oracle packages. It only invokes `bean-check` and `bean-query` as external programs.

| Environment | Distribution | License evidence at pinned version |
| --- | --- | --- |
| Schema check | jsonschema-rs 0.66.1 | MIT (wheel metadata); prebuilt, not a product dependency |
| CLI only | Beancount 3.2.3 | GPL-2.0-only (wheel metadata) |
| CLI only | Beanquery 0.2.0 | GPLv2 classifier and GPL v2 license text; no assumption of later-version permission |
| CLI only | click 8.5.1, python-dateutil 4.0.0 | BSD-3-Clause |
| CLI only | regex 2026.12.10 | Apache-2.0 AND CNRI-Python |
| CLI only | TatSu-LTS 5.16.0 | BSD-style **with additional acknowledgment clause 4**, not plain BSD-3-Clause. Do not reuse or bundle. |
| CLI only | tzdata 2026.6 | Apache-2.0 metadata |

Runtime inputs: CPython 3.13.11 and uv 0.9.28 already installed on the Mac; neither shipped here.
No GPL code, third-party example data, reference outputs, libraries or executables are bundled.
`oracle/expected.csv` is a hand calculation, not a capture from either tool.

## Development only

`package-lock.json` pins these for type checking. The engine in `src/` imports nothing outside `src/`,
and no package below is bundled or needed at run time. License evidence is the package metadata.

| Distribution | License |
| --- | --- |
| typescript 7.0.2 and its one `@typescript/typescript-*` platform package | Apache-2.0 |
| @types/node 24.19.5, undici-types 7.24.6 | MIT |

## References only

Source identity = GitHub owner/repo at commit, followed by path and SHA-256 of that raw file.
None checked out, built or imported. Do not fork rustledger. Cala's license pin covers the named
file only, not separately licensed tools. Do not copy spreadsheet implementation code either.

| Repository and commit | File | Evidence | SHA-256 |
| --- | --- | --- | --- |
| GaloyMoney/cala `0f05c432195349e25efab7c4651dc166af2637e5` | LICENSE | Apache-2.0 | `c71d239df91726fc519c6eb72d318ec65820627232b2f796219e87dcf35d0ab4` |
| hupe1980/doubleentry `f60ed39ccf4d286c4e5c3d4a01b8661cd1b96d88` | Cargo.toml | 0.11.0, MIT OR Apache-2.0 | `90ce099517597bcd6239a2ab8ba403f8caa9a44cf3843158126b31ba2c3224ec` |
| same doubleentry pin | LICENSE-MIT | MIT | `4c4675e2e65619ab8a06d265a6ea8d0e347973d9de785b9d3fce0e1f837e5be4` |
| same doubleentry pin | LICENSE-APACHE | Apache-2.0 | `17639e28e9226bf64e33f5862488cdf81847e8e300f9ef556aed8b1e1ee6854e` |
| rustledger/rustledger `df5794354fa7ff1ac6e962c118be3e34d916d0ef` | Cargo.toml | GPL-3.0-only, excluded | `a233ba1f4966500dcf77c549c7f74f82703ac4fdefc88284cd77c4551de9e929` |
| same rustledger pin | LICENSE | GPL v3 | `3972dc9744f6499f0f9b2dbf76696f2ae7ad8af9b23dde66d6af86c9dfb36986` |
