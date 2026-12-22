import { writeFileSync } from 'node:fs';

writeFileSync(new URL('./postinstall-ran.txt', import.meta.url), 'postinstall ran\n');
