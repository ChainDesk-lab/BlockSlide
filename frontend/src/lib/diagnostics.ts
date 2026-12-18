/**
 * The address | connector | chain readout in the bottom corner is a support tool, not product UI.
 * It shows in development only. Production never renders it: no URL parameter or stored flag turns it on.
 */
export function diagnosticsEnabled(nodeEnv: string | undefined): boolean {
  return nodeEnv !== "production";
}
