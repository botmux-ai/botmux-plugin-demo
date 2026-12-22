import { startDemoService } from '../../../../shared/service';

const port = Number(process.env.PORT ?? 9358);
startDemoService({ port, body: 'botmux demo lifecycle service\n' });
