# U0 offline evidence fixtures

Both bundles are original, synthetic test data and released under the repository's MIT license.
No sources, images or responses were downloaded. “青鹭港” and its issuing bodies are fictional.
The SVG is original geometric artwork used as an *unverified image candidate*; its redistribution
permission does not establish what the image depicts. Do not use it as corroboration.

- **normal**: the source gives comparable annual totals (十二万册, 十六万册) for the same
  scope and unit. “增加四万册” is supported within the simulated dataset.
- **conflict**: a second source gives 十八万册 for the same 2024 scope and unit.
  Both reports are preserved, but the 2024 value is an open question, not a confirmed claim.

`run.json` binds `inputs.json` and `response.json` by raw-byte SHA-256. Tests use the run's
relative plan and cache paths as logical names for those frozen files and map the project evidence inputs
to `evidence.json` and `image.svg`; no provider or URL is needed. A fixture replay check does
not constitute human review of the production data/permission design.

U3 uses `normal/script-response.json` as a synthetic model response against the applied U2
normal bundle. The conflict bundle must stop before script generation or a model request.

U4 uses `normal/shot-response.json` for the requirement review, including an explicitly
non-factual use of the original SVG. `conflict/shot-binding.json` is an attempted binding
of the disputed-period ID to the wrong scene and must not become a storyboard shot.
