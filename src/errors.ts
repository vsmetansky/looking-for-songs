/** The platform is supported but this deployment isn't set up to reach it. */
export class ConfigurationError extends Error {
  override name = "ConfigurationError";
}

/** The platform's API was unreachable or returned something unusable. */
export class UpstreamError extends Error {
  override name = "UpstreamError";
}
