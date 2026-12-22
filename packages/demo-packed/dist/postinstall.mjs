// packages/demo-packed/src/postinstall.ts
import { writeFileSync } from "node:fs";
writeFileSync(new URL("./postinstall-ran.txt", import.meta.url), `postinstall ran
`);
