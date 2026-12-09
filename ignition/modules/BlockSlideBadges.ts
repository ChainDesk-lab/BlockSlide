import { buildModule } from "@nomicfoundation/hardhat-ignition/modules";
import { getAddress } from "viem";

/**
 * Deploys BlockSlideBadges (docs/design/ACHIEVEMENT_BADGES.md), owned by the team Safe from the
 * constructor: the deploying wallet never owns it, and there is no ownership transfer to do.
 *
 *   npx hardhat ignition deploy ./ignition/modules/BlockSlideBadges.ts --network celo --build-profile production
 *
 * Then follow docs/runbooks/BADGES_GO_LIVE_RUNBOOK.md (checks, Celoscan verification, race roots).
 */
const GAME2048_PROXY = getAddress("0xD551317265B9c4D1D453d399D8b8fa0b98D8ceB6");
const TEAM_SAFE = getAddress("0x53C12c3F238F41a57282579aC659A1741375C773");
const METADATA_BASE = "https://blockslide.app/badges/metadata/";

export default buildModule("BlockSlideBadges", (m) => {
  const game = m.getParameter("game", GAME2048_PROXY);
  const owner = m.getParameter("owner", TEAM_SAFE);
  const metadataBase = m.getParameter("metadataBase", METADATA_BASE);
  const badges = m.contract("BlockSlideBadges", [game, owner, metadataBase]);
  return { badges };
});
