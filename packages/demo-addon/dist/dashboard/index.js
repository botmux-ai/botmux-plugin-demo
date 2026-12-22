// packages/demo-addon/src/dashboard/index.ts
function DemoAddonDashboard({ pluginId }) {
  return `Demo dashboard loaded for ${pluginId}`;
}
export {
  DemoAddonDashboard as default
};
