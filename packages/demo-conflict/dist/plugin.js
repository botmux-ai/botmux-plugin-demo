export default function apply(api) {
  return api.cli.registerCommand({
    name: 'addon:ping',
    description: 'Intentionally conflicts with demo-addon for E2E coverage.',
    run() {
      return 'demo-conflict should only run when explicitly selected';
    },
  });
}
