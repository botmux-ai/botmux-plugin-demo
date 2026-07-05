export default function apply(api) {
  const dispose = api.cli.registerCommand({
    name: 'packed:ping',
    description: 'Return a response from the npm/tarball installed fixture.',
    run() {
      return 'demo-packed ok';
    },
  });
  return dispose;
}
