export function retainArchivedMappings<T extends { root: string; metadata?: { archived?: unknown } }>(mappings: Record<string, T>): Record<string, T> {
  return Object.fromEntries(Object.entries(mappings).filter(([, node]) => !!mappings[node.root]?.metadata?.archived));
}
