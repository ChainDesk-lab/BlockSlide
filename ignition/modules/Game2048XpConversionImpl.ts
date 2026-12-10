import { buildModule } from "@nomicfoundation/hardhat-ignition/modules";
import { getAddress } from "viem";

/**
 * Deploys the Game2048 implementation with XP to G$ conversion and the consumeUndo access fix
 * (docs/design/XP_CONVERSION.md). DEPLOY ONLY: it does not upgrade the proxy. The Safe upgrades it with
 * upgradeToAndCall(impl, "0x") from the file scripts/release/make-xp-conversion-safe-batch.ts writes.
 *
 * ubiRecipient stays GoodDollar's production UBIScheme on Celo, exactly as in the live UBI v3 implementation.
 * Conversion is off after the upgrade (all settings 0) until the Safe sets them.
 *
 *   npx hardhat ignition deploy ./ignition/modules/Game2048XpConversionImpl.ts --network celo --build-profile production
 *
 * Storage: appends slots 54–62 only (scripts/checks/check-storage-layout.ts).
 */
const CELO_UBI_SCHEME = getAddress("0x43d72Ff17701B2DA814620735C39C620Ce0ea4A1");

export default buildModule("Game2048XpConversionImpl", (m) => {
  const ubiRecipient = m.getParameter("ubiRecipient", CELO_UBI_SCHEME);
  const implementation = m.contract("Game2048", [ubiRecipient], { id: "Game2048XpConversion" });
  return { implementation };
});
