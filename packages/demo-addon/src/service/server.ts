import { startDemoService } from '../../../../shared/service';

if (process.argv.includes('--check')) process.exit(0);

function argValue(flag: string): string | undefined {
  const index = process.argv.indexOf(flag);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

const port = Number(argValue('--port') ?? process.env.PORT ?? 9356);
startDemoService({ port, body: 'botmux demo addon service\n' });
