type Result = "candidate-present" | "no-candidate" | "inconclusive";

function validPackages(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= 256 &&
    value.every(name => typeof name === "string" && name.length <= 255 &&
      /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/.test(name));
}

function classify(value: unknown): Result {
  if (!value || typeof value !== "object") return "inconclusive";
  const { browserPackages, servicePackages } = value as Record<string, unknown>;
  if (!validPackages(browserPackages) || !validPackages(servicePackages)) return "inconclusive";
  const services = new Set(servicePackages);
  return browserPackages.some(name => services.has(name)) ? "candidate-present" : "no-candidate";
}

// The injected operation only queries PackageManager. Never return package names or errors.
export async function checkAppCustomTabs(query: () => Promise<unknown>, limitMs = 5_000): Promise<Result> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<Result>(resolve => {
    timer = setTimeout(() => resolve("inconclusive"), limitMs);
  });
  try {
    return await Promise.race([
      deadline,
      Promise.resolve().then(query).then(classify).catch(() => "inconclusive" as const),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
