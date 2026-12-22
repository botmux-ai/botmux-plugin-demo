export interface DemoDashboardProps {
  pluginId: string;
}

export default function DemoAddonDashboard({ pluginId }: DemoDashboardProps): string {
  return `Demo dashboard loaded for ${pluginId}`;
}
