// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import "@openzeppelin/contracts-upgradeable/proxy/utils/Initializable.sol";
import "@openzeppelin/contracts-upgradeable/proxy/utils/UUPSUpgradeable.sol";
import "@openzeppelin/contracts-upgradeable/access/OwnableUpgradeable.sol";
import { IERC20 as OZIERC20 } from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import { SafeERC20 } from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
// Stateless (EIP-1153 transient storage): adds no storage slots to the proxy.
import { ReentrancyGuardTransient } from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";

interface IERC20 {
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
    function balanceOf(address account) external view returns (uint256);
}

// GoodDollar IdentityV2 — isWhitelisted returns true for verified humans
interface IIdentity {
    function isWhitelisted(address user) external view returns (bool);
    /// The verified wallet a wallet belongs to: itself if verified, its verified owner if it is a
    /// connected account, address(0) otherwise. One root = one verified person.
    function getWhitelistedRoot(address user) external view returns (address);
}

/// @title BlockSlide — onchain 2048 with G$ milestone rewards, XP, streaks, shop, and cosmetics
///
/// Anti-cheat: player commits keccak256(seed) before playing. On submit, the seed
/// is revealed and verified, preventing cherry-picking a lucky seed post-game.
///
/// Shop (G$ payments go to treasury):
///   - Streak Shield: non-consumable, protects against one streak break per shield owned
///   - 2x / 5x XP Boost: applies multiplier for 5 hours (changed from 24h)
///   - Undo Move: consumable, credits per player, consumeUndo decrements
///   - Cosmetics: catalog of visual items (tile skins, avatar accessories, etc)
///
/// XP:
///   - Base XP per game = score / 10.
///   - Achieving a 5-move combo (5 consecutive merging moves) multiplies that
///     game's XP by 5 before any boost is applied.
///   - An active XP boost then multiplies the result by 2 or 5.
///   - Lifetime XP (`xp`) ranks players and never decreases. Spendable XP
///     (`spendableXp`) is the game's XP before any boost; verified players
///     convert it into a share of a weekly G$ pool set by the owner
///     (docs/design/XP_CONVERSION.md).
///
/// Upgradeable via UUPS proxy — only the owner can authorize upgrades.
contract Game2048 is Initializable, UUPSUpgradeable, OwnableUpgradeable, ReentrancyGuardTransient {
    using SafeERC20 for OZIERC20;

    // ─── Interfaces ───────────────────────────────────────────────────────────

    IERC20    public gDollar;
    IIdentity public identity;

    // ─── Milestone reward constants ───────────────────────────────────────────

    uint256 public constant REWARD_256  = 5e18;
    uint256 public constant REWARD_512  = 15e18;
    uint256 public constant REWARD_1024 = 40e18;
    uint256 public constant REWARD_2048 = 100e18;

    uint256 public constant SESSION_TIMEOUT = 2 hours;
    /// V8: claim window default and the bound. The claim loop runs at most MAX_CLAIM_WINDOW_DAYS times.
    uint256 public constant DEFAULT_CLAIM_WINDOW_DAYS = 7;
    uint256 public constant MAX_CLAIM_WINDOW_DAYS = 30;
    uint256 public constant BOOST_DURATION_V6  = 5 hours;  // Changed from 24 hours in V5

    uint8 private constant MILESTONE_256  = 1 << 0;
    uint8 private constant MILESTONE_512  = 1 << 1;
    uint8 private constant MILESTONE_1024 = 1 << 2;
    uint8 private constant MILESTONE_2048 = 1 << 3;

    uint256 public constant COMBO_THRESHOLD    = 5;  // moves needed to trigger 5x XP
    uint256 public constant COMBO_XP_MULTIPLIER = 5;

    // ─── GoodDollar UBI contribution ──────────────────────────────────────────
    //
    // 5% of every paid shop purchase is sent, in the same transaction, to the
    // GoodDollar UBI scheme. The buyer pays exactly the listed price; the
    // contribution is carved out of it (rounded down, as GoodCollective does)
    // and the rest stays in this contract's treasury as before.
    //
    // Route (verified Oct 2026): a checked G$ transfer to the UBIScheme proxy,
    // whose daily pool is computed from its own G$ balance. GoodDollar's own
    // GoodCollective factories on Celo send their 500 bps protocol fee to
    // 0x43d72Ff17701B2DA814620735C39C620Ce0ea4A1 the same way.
    //
    // Neither the rate nor the recipient is owner-configurable: changing them
    // requires a reviewed upgrade. The recipient is an implementation
    // immutable, set when the implementation is deployed (no proxy storage).

    uint256 public constant UBI_CONTRIBUTION_BPS     = 500;    // 5%
    uint256 public constant MAX_UBI_CONTRIBUTION_BPS = 1_000;  // safety cap for any future change
    uint256 private constant BPS_DENOMINATOR         = 10_000;

    /// GoodDollar UBIScheme (Celo production: 0x43d72Ff17701B2DA814620735C39C620Ce0ea4A1).
    address public immutable ubiRecipient;

    /// Shop items, for the contribution event.
    enum ShopItem { StreakShield, XpBoost, UndoMove, Cosmetic }

    // ─── Structs ──────────────────────────────────────────────────────────────

    struct Session {
        bool   active;
        uint64 startTime;
        bytes32 seedHash;
    }

    struct LeaderboardEntry {
        address player;
        uint256 score;
        uint32  highestTile;
    }

    struct XpBoost {
        uint8  multiplier; // 2 or 5
        uint64 expiry;     // unix timestamp
    }

    struct CosmeticItem {
        uint256 price;
        bool    exists;
    }

    /// One conversion week. `pool` and `ceiling` are fixed when the week opens (its first
    /// conversion); `rate` is fixed when it closes.
    struct ConversionWeek {
        uint256 pool;     // G$ (wei) reserved for the week
        uint256 totalXp;  // XP converted by everyone in the week
        uint256 ceiling;  // most G$ (wei) per XP, as set when the week opened
        uint256 rate;     // G$ (wei) per XP paid out: min(pool / totalXp, ceiling)
        bool    closed;
    }

    // ─── Core game state ──────────────────────────────────────────────────────

    mapping(address => Session)          public sessions;
    mapping(address => uint256)          public bestScore;
    mapping(address => uint32)           public bestTile;
    mapping(address => uint8)            public claimedMilestones;

    LeaderboardEntry[10] private _leaderboard;
    bool                 public leaderboardSeeded = false;

    // ─── XP & shop state ──────────────────────────────────────────────────────

    mapping(address => uint256)  public xp;
    mapping(address => uint256)  public streakCount;
    mapping(address => uint256)  public lastPlayTimestamp;
    mapping(address => uint256)  public shieldCount;    // shields in inventory
    mapping(address => XpBoost)  public xpBoost;

    // Shop prices (G$, owner-adjustable)
    uint256 public shieldPrice;
    uint256 public boost2xPrice;
    uint256 public boost5xPrice;

    // ─── Username state (appended in V4 — keep at end for UUPS layout safety) ──

    mapping(address => string)  public usernames;   // player => display name
    mapping(bytes32 => address) public nameOwner;    // keccak(lowercased name) => owner
    mapping(address => bytes32) private _nameKey;     // owner => their current name hash

    // ─── Referral state (appended in V5 — keep at end for UUPS layout safety) ──

    mapping(address => address) public referrerOf;   // player => their referrer (set once, immutable)
    mapping(address => uint256) public referralCount; // referrer => count of players they referred

    // ─── V6: New shop items — appended after referral state ─────────────────────

    // Undo Move shop item: consumable credits per player
    mapping(address => uint256) public undoCredits;
    uint256 public undoPrice;

    // Cosmetics catalog: itemId => CosmeticItem (price, exists flag)
    mapping(uint256 => CosmeticItem) public cosmeticCatalog;
    // Cosmetics ownership: player => (itemId => owned)
    mapping(address => mapping(uint256 => bool)) public cosmeticsOwned;

    // ─── V7: daily game reward and shop treasury — appended after cosmetics (slots 54+) ─────
    // Append-only: nothing above this line moves. Do not reorder or insert here in later versions.

    /// Shop revenue after the UBI contribution goes here (the Safe). Purchases revert while it is unset.
    address public treasury;                                                      // slot 54
    /// Milestone rewards (256/512/1024/2048). initializeV7 turns them off; fresh deployments start on.
    bool    public milestoneRewardsEnabled;                                       // slot 54 (packed, offset 20)
    bool    public dailyRewardEnabled;                                            // slot 54 (packed, offset 21)
    uint256 public dailyRewardAmount;      // G$ paid per reward                 // slot 55
    uint256 public dailyGamesPerReward;    // every Nth qualifying game of the UTC day pays   // slot 56
    uint256 public dailyRewardsPerPlayer;  // at most this many rewards per player per UTC day // slot 57
    uint256 public dailyRewardBudget;      // G$ paid to all players per UTC day               // slot 58
    uint256 public minScoreToCount;        // score points; a game below this is not counted   // slot 59
    /// player => UTC day => qualifying games (completed, verified, score >= minScoreToCount).
    mapping(address => mapping(uint256 => uint256)) public dailyQualifyingGames;  // slot 60
    /// player => UTC day => daily rewards paid.
    mapping(address => mapping(uint256 => uint256)) public dailyRewardsPaid;      // slot 61
    /// UTC day => G$ paid to all players that day.
    mapping(uint256 => uint256) public dailyBudgetSpent;                          // slot 62 (next free: 63)

    // ─── V8: daily reward is earned at submit and claimed separately — appended after V7 (slots 63+) ─────
    // Append-only: nothing above this line moves. Do not reorder or insert here in later versions.

    /// Days an earned reward stays claimable, counted from its UTC day (earned day d is claimable through d + window - 1).
    uint256 public claimWindowDays;                                               // slot 63
    /// player => UTC day => daily rewards earned (recorded at submit, not yet paid).
    mapping(address => mapping(uint256 => uint256)) public dailyRewardsEarned;    // slot 64
    /// player => UTC day => daily rewards claimed (paid out) for rewards earned that day.
    mapping(address => mapping(uint256 => uint256)) public dailyRewardsClaimed;   // slot 65
    /// player => UTC day => G$ earned that day (sum of the amounts reserved at submit).
    mapping(address => mapping(uint256 => uint256)) public dailyRewardsEarnedAmount;   // slot 66
    /// player => UTC day => G$ claimed that day.
    mapping(address => mapping(uint256 => uint256)) public dailyRewardsClaimedAmount;  // slot 67

    /// Why a daily reward was not paid (DailyRewardSkipped). A skipped reward never reverts the score.
    enum SkipReason { BudgetExhausted, PoolBalanceLow, TransferFailed, IdentityUnavailable }

    /// Version of this implementation. Bumped with each upgrade; no storage.
    uint256 public constant IMPLEMENTATION_VERSION = 9;

    // ─── V9: XP to G$ conversion — appended after V8 (slots 68+) ─────
    // Append-only: nothing above this line moves. docs/design/XP_CONVERSION.md.

    /// Spendable XP per wallet: the game's XP before any boost. Converting subtracts from it.
    mapping(address => uint256) public spendableXp;                          // slot 68
    /// G$ (wei) per week; 0 = no new weeks open.
    uint256 public weeklyPool;                                               // slot 69
    /// Ceiling, G$ (wei) per XP, applied to the week when it opens.
    uint256 public maxRatePerXp;                                             // slot 70
    uint256 public minConversionXp;                                          // slot 71
    /// Per GoodDollar root per week; 0 = conversions stopped.
    uint256 public weeklyCapXp;                                              // slot 72
    /// G$ owed to converters: open pools plus unclaimed shares.
    uint256 public conversionReserved;                                       // slot 73
    mapping(uint256 => ConversionWeek) public conversionWeeks;               // slot 74
    /// week => wallet => XP converted (zeroed once claimed).
    mapping(uint256 => mapping(address => uint256)) public convertedXp;      // slot 75
    /// week => GoodDollar root => XP converted (the cap).
    mapping(uint256 => mapping(address => uint256)) public personConvertedXp; // slot 76

    /// Hard limits on the owner's conversion settings; raising them needs a reviewed upgrade.
    uint256 public constant MAX_WEEKLY_POOL     = 1_000_000e18; // G$ per week
    uint256 public constant MAX_RATE_PER_XP     = 1e18;         // 1 G$ per XP
    uint256 public constant MAX_WEEKLY_CAP_XP   = 10_000_000;   // XP per person per week

    // ─── Events ───────────────────────────────────────────────────────────────

    event SessionStarted(address indexed player);
    event ScoreSubmitted(address indexed player, uint256 score, uint32 highestTile);
    event RewardPaid(address indexed player, uint32 milestone, uint256 amount);
    event XpEarned(address indexed player, uint256 amount, uint256 total);
    event StreakUpdated(address indexed player, uint256 streak);
    event ShieldPurchased(address indexed player, uint256 count, uint256 pricePaid);
    event XpBoostPurchased(address indexed player, uint8 multiplier, uint64 expiry, uint256 pricePaid);
    event UndoPurchased(address indexed player, uint256 quantity, uint256 pricePaid);
    event UndoConsumed(address indexed player);
    event CosmeticPurchased(address indexed player, uint256 indexed itemId, uint256 pricePaid);
    event ShopPricesUpdated(uint256 shield, uint256 boost2x, uint256 boost5x, uint256 undo);
    event CosmeticCatalogUpdated(uint256 indexed itemId, uint256 price, bool exists);
    event UsernameSet(address indexed player, string name);
    /// Emitted only after the contribution transfer has succeeded.
    /// itemId: boost multiplier for XpBoost, cosmetic id for Cosmetic, 0 otherwise.
    event UbiContribution(
        address indexed buyer,
        ShopItem indexed item,
        uint256 itemId,
        uint256 quantity,
        uint256 amountPaid,
        uint256 contribution,
        address indexed recipient
    );
    event ReferrerSet(address indexed player, address indexed referrer);
    event SpendableXpCredited(address indexed player, uint256 amount, uint256 total);
    event XpConverted(address indexed player, uint256 indexed week, uint256 xp, address indexed root);
    event ConversionWeekOpened(uint256 indexed week, uint256 pool, uint256 ceiling);
    event ConversionWeekClosed(uint256 indexed week, uint256 totalXp, uint256 rate, uint256 returned);
    event ConversionClaimed(address indexed player, uint256 indexed week, uint256 xp, uint256 amount);
    event ConversionParamsSet(uint256 weeklyPool, uint256 maxRatePerXp, uint256 minConversionXp, uint256 weeklyCapXp);

    event TreasuryUpdated(address indexed treasury);
    event MilestoneRewardsSet(bool enabled);
    event DailyRewardConfigSet(bool enabled, uint256 amount, uint256 gamesPerReward, uint256 rewardsPerPlayer, uint256 budget, uint256 minScore);
    /// A daily reward was paid. `day` is block.timestamp / 1 days (UTC).
    event DailyRewardPaid(address indexed player, uint256 day, uint256 amount);
    /// A reward was due but not paid, and why. The score was still recorded.
    event DailyRewardSkipped(address indexed player, uint256 day, SkipReason reason);
    /// V8: a daily reward was earned at submit and reserved against the day's budget. Nothing is transferred yet.
    event DailyRewardEarned(address indexed player, uint256 day, uint256 amount);
    /// V8: the player claimed `count` earned rewards for a total of `amount` G$.
    event DailyRewardsClaimed(address indexed player, uint256 count, uint256 amount);
    /// V8: the claim window changed.
    event ClaimWindowSet(uint256 days_);

    // ─── Errors ───────────────────────────────────────────────────────────────

    error NotVerifiedHuman();
    error SessionAlreadyActive();
    error NoActiveSession();
    error SessionExpired();
    error InvalidSeed();
    error InvalidMoveCount();
    error InvalidTileValue();
    error InvalidComboCount();
    error InvalidBoostMultiplier();
    error UsernameTaken();
    error InvalidUsername();
    error LeaderboardAlreadySeeded();
    error ZeroPriceNotAllowed();
    error CosmeticDoesNotExist();
    error InsufficientUndoCredits();
    error ReferrerAlreadySet();
    error CannotReferSelf();
    error InvalidReferrer();
    error InvalidUbiRecipient();
    error UbiRateAboveCap();
    error TreasuryNotSet();
    error InvalidTreasury();
    error InvalidDailyConfig();
    error NothingToClaim();
    error PoolBalanceLow();
    error ClaimTransferFailed();
    error InvalidClaimWindow();
    error NotPlayer();
    error ConversionOff();
    error BelowMinimum();
    error AboveWeeklyCap();
    error NotEnoughSpendableXp();
    error PoolNotFunded();
    error WeekNotOver();
    error WeekNotOpen();
    error WeekAlreadyClosed();
    error ParamAboveLimit();
    error InvalidConversionParams();
    error AmountAboveFreeTreasury();
    error ConversionFundsReserved();

    // ─── Init ─────────────────────────────────────────────────────────────────

    /// @custom:oz-upgrades-unsafe-allow constructor
    constructor(address _ubiRecipient) {
        if (_ubiRecipient == address(0)) revert InvalidUbiRecipient();
        if (UBI_CONTRIBUTION_BPS > MAX_UBI_CONTRIBUTION_BPS) revert UbiRateAboveCap();
        ubiRecipient = _ubiRecipient;
        _disableInitializers();
    }

    function initialize(address _gDollar, address _identity) external initializer {
        __Ownable_init(msg.sender);
        gDollar  = IERC20(_gDollar);
        identity = IIdentity(_identity);
        // Default shop prices
        shieldPrice  = 25e18;  // 25 G$
        boost2xPrice = 50e18;  // 50 G$
        boost5xPrice = 125e18; // 125 G$
        undoPrice    = 40e18;  // 40 G$ for undo move credit

        // V7 defaults for a fresh deployment. The treasury is set separately (purchases revert until it is).
        milestoneRewardsEnabled = true;
        _applyDailyDefaults();
        claimWindowDays = DEFAULT_CLAIM_WINDOW_DAYS;
    }

    /// The V7 upgrade. Run by upgradeToAndCall in the same transaction as the upgrade, so no purchase
    /// can land in between. onlyOwner: the proxy keeps msg.sender through upgradeToAndCall (the Safe), and
    /// anyone else who reaches this before it has run is refused.
    /// Milestone rewards are turned off here; the daily reward starts with the defaults.
    function initializeV7(address _treasury) external onlyOwner reinitializer(7) {
        _setTreasury(_treasury);
        milestoneRewardsEnabled = false;
        emit MilestoneRewardsSet(false);
        _applyDailyDefaults();
    }

    /// The V8 upgrade: daily rewards are earned at submit and claimed with claimDailyRewards(). Run by
    /// upgradeToAndCall in the same transaction as the upgrade. onlyOwner, as initializeV7.
    function initializeV8() external onlyOwner reinitializer(8) {
        claimWindowDays = DEFAULT_CLAIM_WINDOW_DAYS;
        emit ClaimWindowSet(DEFAULT_CLAIM_WINDOW_DAYS);
    }

    /// Owner sets how many UTC days an earned reward stays claimable (1 to MAX_CLAIM_WINDOW_DAYS).
    function setClaimWindowDays(uint256 days_) external onlyOwner {
        if (days_ == 0 || days_ > MAX_CLAIM_WINDOW_DAYS) revert InvalidClaimWindow();
        claimWindowDays = days_;
        emit ClaimWindowSet(days_);
    }

    /// Pays every earned, unclaimed daily reward still inside the claim window. Re-checks verification at
    /// claim time. Marks the rewards claimed before the transfer (checks-effects-interactions).
    function claimDailyRewards() external nonReentrant {
        address player = msg.sender;
        if (!identity.isWhitelisted(player)) revert NotVerifiedHuman();
        uint256 today = block.timestamp / 1 days;
        (uint256 count, uint256 amount, ) = _claimable(player, today);
        if (count == 0) revert NothingToClaim();
        // Only free G$ pays rewards: G$ reserved for conversion weeks belongs to the converters.
        if (_freeBalanceOrZero() < amount) revert PoolBalanceLow();

        _markClaimed(player, today);
        emit DailyRewardsClaimed(player, count, amount);
        if (!gDollar.transfer(player, amount)) revert ClaimTransferFailed();
    }

    /// What `player` can claim now: count and G$ of unclaimed rewards inside the window, and the expiry
    /// (start of the UTC day after the window closes) of the oldest one. Zero when nothing is claimable.
    function claimableDailyRewards(address player)
        external
        view
        returns (uint256 count, uint256 amount, uint256 oldestExpiry)
    {
        uint256 today = block.timestamp / 1 days;
        uint256 oldestDay;
        (count, amount, oldestDay) = _claimable(player, today);
        if (count > 0) oldestExpiry = (oldestDay + claimWindowDays) * 1 days;
    }

    // ─── Game ─────────────────────────────────────────────────────────────────

    /// Start a new game session. No wallet verification required at this stage.
    /// Verification is only required when submitting the score to claim rewards.
    /// @param seedHash keccak256(seed) — seed drives tile spawning client-side
    function startSession(bytes32 seedHash) external {
        Session storage session = sessions[msg.sender];

        if (session.active && block.timestamp > session.startTime + SESSION_TIMEOUT) {
            session.active = false;
        }
        if (session.active) revert SessionAlreadyActive();

        sessions[msg.sender] = Session({
            active:    true,
            startTime: uint64(block.timestamp),
            seedHash:  seedHash
        });

        emit SessionStarted(msg.sender);
    }

    /// Submit result of a completed game.
    /// NOTE: V6 removes verification gate from submission itself. Verification is only
    /// required for G$ milestone rewards (see _payMilestoneRewards).
    /// @param score        Final score
    /// @param highestTile  Highest tile reached (power of 2, 2–131072)
    /// @param moveCount    Total moves made (1–10 000)
    /// @param seed         Seed revealed to match the committed hash
    /// @param comboMoves   Longest run of consecutive merging moves achieved
    function submitScore(
        uint256 score,
        uint32  highestTile,
        uint256 moveCount,
        bytes32 seed,
        uint256 comboMoves
    ) external {
        // V6: Removed verification gate — players can submit without verification,
        // but only verified players receive G$ rewards (checked in _payMilestoneRewards).

        Session storage session = sessions[msg.sender];
        if (!session.active)                                              revert NoActiveSession();
        if (block.timestamp > session.startTime + SESSION_TIMEOUT)       revert SessionExpired();
        if (keccak256(abi.encodePacked(seed)) != session.seedHash)       revert InvalidSeed();
        if (moveCount < 1 || moveCount > 10_000)                         revert InvalidMoveCount();
        if (comboMoves > moveCount)                                       revert InvalidComboCount();
        if (highestTile < 2 || highestTile > 131_072)                    revert InvalidTileValue();
        if ((highestTile & (highestTile - 1)) != 0)                      revert InvalidTileValue();

        session.active = false;

        if (score > bestScore[msg.sender]) bestScore[msg.sender] = score;
        if (highestTile > bestTile[msg.sender]) bestTile[msg.sender] = highestTile;

        emit ScoreSubmitted(msg.sender, score, highestTile);

        _awardXp(msg.sender, score, comboMoves);
        _updateStreak(msg.sender);
        _payMilestoneRewards(highestTile);
        _recordDailyReward(msg.sender, score);
        _updateLeaderboard(msg.sender, score, highestTile);
    }

    /// Anyone can expire a timed-out session.
    function expireSession(address player) external {
        Session storage session = sessions[player];
        if (!session.active) revert NoActiveSession();
        require(block.timestamp > session.startTime + SESSION_TIMEOUT, "Not expired yet");
        session.active = false;
    }

    // ─── Shop ─────────────────────────────────────────────────────────────────

    /// Buy one streak shield. Shields sit in inventory until a missed day consumes one.
    function buyStreakShield() external nonReentrant {
        if (shieldPrice == 0) revert ZeroPriceNotAllowed();
        _collectPayment(ShopItem.StreakShield, 0, 1, shieldPrice);
        uint256 count = ++shieldCount[msg.sender];
        emit ShieldPurchased(msg.sender, count, shieldPrice);
    }

    /// Buy an XP boost that multiplies game XP earned for 5 hours (changed from 24h).
    /// @param multiplier 2 for 2× boost, 5 for 5× boost
    function buyXpBoost(uint8 multiplier) external nonReentrant {
        if (multiplier != 2 && multiplier != 5) revert InvalidBoostMultiplier();
        uint256 price = multiplier == 2 ? boost2xPrice : boost5xPrice;
        if (price == 0) revert ZeroPriceNotAllowed();
        _collectPayment(ShopItem.XpBoost, multiplier, 1, price);
        uint64 expiry = uint64(block.timestamp + BOOST_DURATION_V6);
        xpBoost[msg.sender] = XpBoost({ multiplier: multiplier, expiry: expiry });
        emit XpBoostPurchased(msg.sender, multiplier, expiry, price);
    }

    /// Buy undo move credits (consumable). Each credit can be used once per game session.
    /// @param quantity Number of undo credits to purchase
    function buyUndoMove(uint256 quantity) external nonReentrant {
        if (quantity == 0) revert("Quantity must be > 0");
        if (undoPrice == 0) revert ZeroPriceNotAllowed();
        uint256 totalCost = undoPrice * quantity;
        _collectPayment(ShopItem.UndoMove, 0, quantity, totalCost);
        undoCredits[msg.sender] += quantity;
        emit UndoPurchased(msg.sender, quantity, totalCost);
    }

    /// Consume one of your own undo credits. Only the player can spend their credits: before this
    /// check anyone could burn anyone's paid credits. The signature is unchanged.
    function consumeUndo(address player) external {
        if (player != msg.sender) revert NotPlayer();
        if (undoCredits[player] == 0) revert InsufficientUndoCredits();
        undoCredits[player]--;
        emit UndoConsumed(player);
    }

    /// Buy a cosmetic item from the catalog.
    /// @param itemId ID of the cosmetic item to purchase
    function buyCosmetic(uint256 itemId) external nonReentrant {
        CosmeticItem storage item = cosmeticCatalog[itemId];
        if (!item.exists) revert CosmeticDoesNotExist();
        if (item.price == 0) revert ZeroPriceNotAllowed();
        _collectPayment(ShopItem.Cosmetic, itemId, 1, item.price);
        cosmeticsOwned[msg.sender][itemId] = true;
        emit CosmeticPurchased(msg.sender, itemId, item.price);
    }

    // ─── Referrals ────────────────────────────────────────────────────────────

    /// Register a referrer for this player. Can only be called once per player (immutable).
    /// Referrer must be a valid address (not zero, not self).
    function registerReferrer(address referrer) external {
        if (referrer == address(0)) revert InvalidReferrer();
        if (referrer == msg.sender) revert CannotReferSelf();
        if (referrerOf[msg.sender] != address(0)) revert ReferrerAlreadySet();

        referrerOf[msg.sender] = referrer;
        referralCount[referrer]++;
        emit ReferrerSet(msg.sender, referrer);
    }

    // ─── Username ───────────────────────────────────────────────────────────────

    /// Claim or change your display name shown on the leaderboard.
    /// Rules: 3–20 chars, only a–z A–Z 0–9 and underscore. Case-insensitive
    /// uniqueness — "Alice" and "alice" are the same name. Free to re-claim your
    /// own name; reverts if someone else owns it.
    function setUsername(string calldata name) external {
        bytes memory b = bytes(name);
        if (b.length < 3 || b.length > 20) revert InvalidUsername();

        // Validate chars and build a lowercased copy for the uniqueness key.
        bytes memory lower = new bytes(b.length);
        for (uint256 i = 0; i < b.length; i++) {
            bytes1 c = b[i];
            if (c >= 0x41 && c <= 0x5A) {
                lower[i] = bytes1(uint8(c) + 32);          // A–Z → a–z
            } else if (
                (c >= 0x61 && c <= 0x7A) ||                 // a–z
                (c >= 0x30 && c <= 0x39) ||                 // 0–9
                c == 0x5F                                    // _
            ) {
                lower[i] = c;
            } else {
                revert InvalidUsername();
            }
        }

        bytes32 key = keccak256(lower);
        address owner_ = nameOwner[key];
        if (owner_ != address(0) && owner_ != msg.sender) revert UsernameTaken();

        // Release the caller's previous name so it can be reused by others.
        bytes32 prevKey = _nameKey[msg.sender];
        if (prevKey != bytes32(0) && prevKey != key) {
            delete nameOwner[prevKey];
        }

        nameOwner[key]        = msg.sender;
        _nameKey[msg.sender]  = key;
        usernames[msg.sender] = name;
        emit UsernameSet(msg.sender, name);
    }

    /// Batch-resolve display names for a list of players (empty string if unset).
    /// Used by the leaderboard to show names instead of addresses in one call.
    function getUsernames(address[] calldata players)
        external
        view
        returns (string[] memory names)
    {
        names = new string[](players.length);
        for (uint256 i = 0; i < players.length; i++) {
            names[i] = usernames[players[i]];
        }
    }

    // ─── XP to G$ conversion ──────────────────────────────────────────────────
    //
    // A verified player converts spendable XP during a week (Monday 00:00 UTC to the next Monday).
    // After the week, converters share that week's pool in proportion to the XP they converted, at
    // most `ceiling` G$ per XP; the rest of the pool returns to the free treasury. The pool is
    // reserved when the week opens, so rewards and withdrawals can never spend it.

    /// Converts `amount` spendable XP into a share of this week's pool. Lifetime XP is unchanged.
    function convertXp(uint256 amount) external nonReentrant {
        uint256 cap = weeklyCapXp;
        if (cap == 0) revert ConversionOff();
        if (amount == 0 || amount < minConversionXp) revert BelowMinimum();
        address root = identity.getWhitelistedRoot(msg.sender);
        if (root == address(0)) revert NotVerifiedHuman();

        uint256 week = currentWeek();
        uint256 personTotal = personConvertedXp[week][root] + amount;
        if (personTotal > cap) revert AboveWeeklyCap();
        uint256 spendable = spendableXp[msg.sender];
        if (amount > spendable) revert NotEnoughSpendableXp();

        ConversionWeek storage w = conversionWeeks[week];
        if (w.pool == 0) {
            // The week's first conversion opens it, only if the whole pool is covered by free G$.
            uint256 pool = weeklyPool;
            if (pool == 0) revert ConversionOff();
            if (freeTreasury() < pool) revert PoolNotFunded();
            uint256 ceiling = maxRatePerXp;
            w.pool = pool;
            w.ceiling = ceiling;
            conversionReserved += pool;
            emit ConversionWeekOpened(week, pool, ceiling);
        }

        spendableXp[msg.sender] = spendable - amount;
        personConvertedXp[week][root] = personTotal;
        convertedXp[week][msg.sender] += amount;
        w.totalXp += amount;
        emit XpConverted(msg.sender, week, amount, root);
    }

    /// Fixes a finished week's rate and returns the unused part of its pool to the free treasury.
    /// Anyone can call it; a claim also closes its week if needed.
    function closeWeek(uint256 week) external {
        if (week >= currentWeek()) revert WeekNotOver();
        ConversionWeek storage w = conversionWeeks[week];
        if (w.pool == 0) revert WeekNotOpen();
        if (w.closed) revert WeekAlreadyClosed();
        _closeWeek(week, w);
    }

    /// Pays the caller's share of each finished week in `weeks_`, to the wallet that converted.
    /// Verification isn't checked again: the XP was given up when converting.
    function claimConversion(uint256[] calldata weeks_) external nonReentrant {
        uint256 now_ = currentWeek();
        uint256 total;
        bool found;
        for (uint256 i = 0; i < weeks_.length; i++) {
            uint256 week = weeks_[i];
            if (week >= now_) revert WeekNotOver();
            uint256 converted = convertedXp[week][msg.sender];
            if (converted == 0) continue;
            found = true;
            ConversionWeek storage w = conversionWeeks[week];
            if (!w.closed) _closeWeek(week, w);
            convertedXp[week][msg.sender] = 0;
            uint256 amount = converted * w.rate;
            total += amount;
            emit ConversionClaimed(msg.sender, week, converted, amount);
        }
        if (!found) revert NothingToClaim();
        if (total > 0) {
            conversionReserved -= total;
            OZIERC20(address(gDollar)).safeTransfer(msg.sender, total);
        }
    }

    function _closeWeek(uint256 week, ConversionWeek storage w) internal {
        uint256 totalXp = w.totalXp;
        uint256 rate = totalXp == 0 ? 0 : w.pool / totalXp;
        if (rate > w.ceiling) rate = w.ceiling;
        uint256 returned = w.pool - rate * totalXp;
        w.rate = rate;
        w.closed = true;
        conversionReserved -= returned;
        emit ConversionWeekClosed(week, totalXp, rate, returned);
    }

    // ─── Owner ────────────────────────────────────────────────────────────────

    event TokensUpdated(address gDollar, address identity);

    /// Update the G$ token and GoodDollar identity addresses. Needed because
    /// the original initialize() committed an incorrect G$ address with no code
    /// on Celo, which made the milestone reward path revert. Owner-only.
    function setTokens(address _gDollar, address _identity) external onlyOwner {
        require(_gDollar != address(0) && _identity != address(0), "zero address");
        // Reserved G$ is owed in the current token; switching tokens would strand it.
        if (_gDollar != address(gDollar) && conversionReserved != 0) revert ConversionFundsReserved();
        gDollar  = IERC20(_gDollar);
        identity = IIdentity(_identity);
        emit TokensUpdated(_gDollar, _identity);
    }

    function fundTreasury(uint256 amount) external onlyOwner {
        gDollar.transferFrom(msg.sender, address(this), amount);
    }

    /// Withdraws free G$ only: G$ reserved for conversion weeks belongs to the converters.
    function withdrawTreasury(uint256 amount) external onlyOwner {
        if (amount > freeTreasury()) revert AmountAboveFreeTreasury();
        gDollar.transfer(owner(), amount);
    }

    /// Where shop revenue (after the UBI contribution) is sent. The Safe in production.
    function setTreasury(address _treasury) external onlyOwner {
        _setTreasury(_treasury);
    }

    function setMilestoneRewardsEnabled(bool enabled) external onlyOwner {
        milestoneRewardsEnabled = enabled;
        emit MilestoneRewardsSet(enabled);
    }

    /// Daily game reward settings. Every value can be changed; the score and the cap are checked on each game.
    /// @param minScore  a game with a lower score is not counted (score points, not G$)
    function setDailyRewardConfig(
        bool enabled,
        uint256 amount,
        uint256 gamesPerReward,
        uint256 rewardsPerPlayer,
        uint256 budget,
        uint256 minScore
    ) external onlyOwner {
        if (gamesPerReward == 0 || amount == 0 || budget == 0) revert InvalidDailyConfig();
        dailyRewardEnabled   = enabled;
        dailyRewardAmount    = amount;
        dailyGamesPerReward  = gamesPerReward;
        dailyRewardsPerPlayer = rewardsPerPlayer;
        dailyRewardBudget    = budget;
        minScoreToCount      = minScore;
        emit DailyRewardConfigSet(enabled, amount, gamesPerReward, rewardsPerPlayer, budget, minScore);
    }

    /// What the game screen shows for `player` today (UTC). `gamesToday` counts qualifying games only.
    /// Progress toward the next reward: gamesToday % gamesPerReward, out of gamesPerReward.
    /// The pool left today is the smaller of today's remaining budget and the contract's balance.
    function dailyProgress(address player) external view returns (DailyProgress memory p) {
        uint256 day = block.timestamp / 1 days;
        uint256 bal = _freeBalanceOrZero();
        uint256 spent = dailyBudgetSpent[day];
        p = DailyProgress({
            day:              day,
            enabled:          dailyRewardEnabled,
            gamesToday:       dailyQualifyingGames[player][day],
            gamesPerReward:   dailyGamesPerReward,
            // Cap used today: rewards paid under V7 that day plus rewards earned since (V8). Same meaning on upgrade day.
            rewardsPaidToday: dailyRewardsPaid[player][day] + dailyRewardsEarned[player][day],
            rewardsPerPlayer: dailyRewardsPerPlayer,
            rewardAmount:     dailyRewardAmount,
            minScore:         minScoreToCount,
            budgetLeftToday:  dailyRewardBudget > spent ? dailyRewardBudget - spent : 0,
            poolBalance:      bal,
            earnedToday:      dailyRewardsEarned[player][day],   // V8 only (earned at submit, since the upgrade)
            claimedToday:     dailyRewardsClaimed[player][day]   // V8 only
        });
    }

    struct DailyProgress {
        uint256 day;
        bool    enabled;
        uint256 gamesToday;
        uint256 gamesPerReward;
        uint256 rewardsPaidToday;   // cap used today: V7 paid + V8 earned (not "claimed")
        uint256 rewardsPerPlayer;
        uint256 rewardAmount;
        uint256 minScore;
        uint256 budgetLeftToday;
        uint256 poolBalance;
        uint256 earnedToday;   // V8: rewards earned today (recorded at submit)
        uint256 claimedToday;  // V8: rewards earned today that have been claimed
    }

    /// Conversion settings. The pool and ceiling apply from the next week that opens; the minimum and
    /// the per-person cap apply at once. Cap 0 stops conversions immediately (claims still work);
    /// pool 0 stops new weeks from opening.
    function setConversionParams(uint256 pool, uint256 ceiling, uint256 minXp, uint256 capXp) external onlyOwner {
        if (pool > MAX_WEEKLY_POOL || ceiling > MAX_RATE_PER_XP || capXp > MAX_WEEKLY_CAP_XP) revert ParamAboveLimit();
        if (ceiling == 0 || minXp == 0 || (capXp != 0 && minXp > capXp)) revert InvalidConversionParams();
        weeklyPool = pool;
        maxRatePerXp = ceiling;
        minConversionXp = minXp;
        weeklyCapXp = capXp;
        emit ConversionParamsSet(pool, ceiling, minXp, capXp);
    }

    /// Update shop prices for existing items (shield, boosts) and new undo item.
    function setShopPrices(
        uint256 _shieldPrice,
        uint256 _boost2xPrice,
        uint256 _boost5xPrice,
        uint256 _undoPrice
    ) external onlyOwner {
        shieldPrice  = _shieldPrice;
        boost2xPrice = _boost2xPrice;
        boost5xPrice = _boost5xPrice;
        undoPrice    = _undoPrice;
        emit ShopPricesUpdated(_shieldPrice, _boost2xPrice, _boost5xPrice, _undoPrice);
    }

    /// Add or update a cosmetic item in the catalog.
    /// @param itemId   Unique ID for this cosmetic
    /// @param price    Price in G$ (must be > 0)
    function setCosmeticPrice(uint256 itemId, uint256 price) external onlyOwner {
        if (price == 0) revert ZeroPriceNotAllowed();
        cosmeticCatalog[itemId] = CosmeticItem({ price: price, exists: true });
        emit CosmeticCatalogUpdated(itemId, price, true);
    }

    /// Remove a cosmetic item from the catalog (sets exists=false).
    /// @param itemId   ID of the cosmetic to remove
    function removeCosmeticItem(uint256 itemId) external onlyOwner {
        delete cosmeticCatalog[itemId];
        emit CosmeticCatalogUpdated(itemId, 0, false);
    }

    /// Seed the leaderboard with historical data during migration. Owner-only,
    /// can only be called once per contract lifetime.
    /// @param players Array of player addresses
    /// @param scores  Array of scores (indices match players array)
    function seedLeaderboard(address[] calldata players, uint256[] calldata scores)
        external
        onlyOwner
    {
        if (leaderboardSeeded) revert LeaderboardAlreadySeeded();
        require(players.length == scores.length, "Length mismatch");
        require(players.length <= 10, "Max 10 entries");

        leaderboardSeeded = true;

        // Sort entries by score descending and populate leaderboard
        uint8 count = uint8(players.length);
        for (uint8 i = 0; i < count; i++) {
            _leaderboard[i] = LeaderboardEntry({
                player:      players[i],
                score:       scores[i],
                highestTile: 0
            });
        }
    }

    // ─── Views ────────────────────────────────────────────────────────────────

    function getLeaderboard() external view returns (LeaderboardEntry[10] memory) {
        return _leaderboard;
    }

    function getSession(address player) external view returns (Session memory) {
        return sessions[player];
    }

    function getXpBoost(address player) external view returns (XpBoost memory) {
        return xpBoost[player];
    }

    function getCosmeticItem(uint256 itemId) external view returns (CosmeticItem memory) {
        return cosmeticCatalog[itemId];
    }

    /// The app checks this to know the conversion upgrade is live.
    function supportsXpConversion() external pure returns (bool) {
        return true;
    }

    /// Weeks run Monday 00:00 UTC to the next Monday (1 Jan 1970 was a Thursday).
    function currentWeek() public view returns (uint256) {
        return (block.timestamp + 3 days) / 1 weeks;
    }

    /// The Unix time week `week` starts (Monday 00:00 UTC). Week 0 started before 1970 and is never used.
    function weekStart(uint256 week) external pure returns (uint256) {
        return week * 1 weeks - 3 days;
    }

    /// G$ in the treasury that isn't owed to converters: what rewards, withdrawals and new pools can use.
    function freeTreasury() public view returns (uint256) {
        uint256 bal = gDollar.balanceOf(address(this));
        uint256 reserved = conversionReserved;
        return bal > reserved ? bal - reserved : 0;
    }

    /// G$ per XP for `week`: final once closed, otherwise what it would be if the week closed now.
    function weekRate(uint256 week) public view returns (uint256) {
        ConversionWeek storage w = conversionWeeks[week];
        if (w.closed) return w.rate;
        if (w.totalXp == 0) return w.pool == 0 ? 0 : w.ceiling;
        uint256 rate = w.pool / w.totalXp;
        return rate > w.ceiling ? w.ceiling : rate;
    }

    /// What `player` can claim now for the finished weeks among `weeks_` (unfinished weeks count 0).
    function claimable(address player, uint256[] calldata weeks_) external view returns (uint256 total) {
        uint256 now_ = currentWeek();
        for (uint256 i = 0; i < weeks_.length; i++) {
            if (weeks_[i] >= now_) continue;
            total += convertedXp[weeks_[i]][player] * weekRate(weeks_[i]);
        }
    }

    function getCosmeticsOwned(address player, uint256[] calldata itemIds)
        external
        view
        returns (bool[] memory owned)
    {
        owned = new bool[](itemIds.length);
        for (uint256 i = 0; i < itemIds.length; i++) {
            owned[i] = cosmeticsOwned[player][itemIds[i]];
        }
    }

    // ─── UUPS ─────────────────────────────────────────────────────────────────

    function _authorizeUpgrade(address) internal override onlyOwner {}

    // ─── Internal ─────────────────────────────────────────────────────────────

    /// The UBI contribution for a payment of `amount`: floor(amount × 5%).
    function ubiContributionFor(uint256 amount) public pure returns (uint256) {
        return (amount * UBI_CONTRIBUTION_BPS) / BPS_DENOMINATOR;
    }

    /// Every paid shop purchase pays through here. Takes exactly `amount` from
    /// the buyer (checked), then forwards the UBI contribution (checked). Any
    /// failure reverts the whole purchase, so a purchase never completes
    /// without its contribution, and no contribution is recorded without the
    /// transfer having succeeded. Free items never reach this function: every
    /// caller rejects a zero price first.
    /// V7: the buyer's payment is split in two checked transfers from the buyer: the UBI contribution to
    /// ubiRecipient, and the rest to the treasury. Nothing is held by this contract. Reverts with
    /// TreasuryNotSet before any transfer while the treasury is unset, so no revenue goes to address(0).
    function _collectPayment(ShopItem item, uint256 itemId, uint256 quantity, uint256 amount) internal {
        address dest = treasury;
        if (dest == address(0)) revert TreasuryNotSet();
        OZIERC20 token = OZIERC20(address(gDollar));
        uint256 contribution = ubiContributionFor(amount);
        if (contribution > 0) token.safeTransferFrom(msg.sender, ubiRecipient, contribution);
        token.safeTransferFrom(msg.sender, dest, amount - contribution);
        if (contribution > 0) {
            emit UbiContribution(msg.sender, item, itemId, quantity, amount, contribution, ubiRecipient);
        }
    }

    function _setTreasury(address _treasury) internal {
        if (_treasury == address(0) || _treasury == address(this)) revert InvalidTreasury();
        treasury = _treasury;
        emit TreasuryUpdated(_treasury);
    }

    function _applyDailyDefaults() internal {
        dailyRewardEnabled    = true;
        dailyRewardAmount     = 25e18;   // 25 G$
        dailyGamesPerReward   = 7;       // the 7th, 14th, … qualifying game of the day
        dailyRewardsPerPlayer = 2;       // at most 50 G$ per player per UTC day
        dailyRewardBudget     = 2_500e18; // 2,500 G$ per UTC day, all players
        minScoreToCount       = 500;
        emit DailyRewardConfigSet(true, 25e18, 7, 2, 2_500e18, 500);
    }

    /// Balance not owed to conversion weeks (the same rule as freeTreasury(), without reverting on a bad token).
    function _freeBalanceOrZero() internal view returns (uint256) {
        uint256 bal = _balanceOrZero();
        uint256 reserved = conversionReserved;
        return bal > reserved ? bal - reserved : 0;
    }

    function _balanceOrZero() internal view returns (uint256) {
        (bool ok, bytes memory ret) = address(gDollar).staticcall(abi.encodeCall(IERC20.balanceOf, (address(this))));
        if (!ok || ret.length < 32) return 0;
        return abi.decode(ret, (uint256));
    }

    /// Records a daily reward for a completed game, if it qualifies. V8: nothing is transferred here; the reward
    /// is earned and reserved against the day's budget, and claimDailyRewards() pays it. It never reverts:
    /// every failure is a skip (DailyRewardSkipped, or nothing), so the score, XP and leaderboard always record.
    /// The verification check is a low-level staticcall: an identity that reverts or has no code skips the
    /// reward instead of reverting submitScore. Unverified games are not counted.
    function _recordDailyReward(address player, uint256 score) internal {
        if (!dailyRewardEnabled || score < minScoreToCount) return;
        uint256 day = block.timestamp / 1 days;

        (bool ok, bytes memory ret) = address(identity).staticcall(abi.encodeCall(IIdentity.isWhitelisted, (player)));
        if (!ok || ret.length < 32) {
            emit DailyRewardSkipped(player, day, SkipReason.IdentityUnavailable);
            return;
        }
        if (!abi.decode(ret, (bool))) return; // unverified: not counted, no reward

        uint256 games = ++dailyQualifyingGames[player][day];
        if (games % dailyGamesPerReward != 0) return;
        // Per-player cap for the day, counting rewards already paid under V7 that day (dailyRewardsPaid).
        if (dailyRewardsPaid[player][day] + dailyRewardsEarned[player][day] >= dailyRewardsPerPlayer) return; // silent

        uint256 amount = dailyRewardAmount;
        if (dailyBudgetSpent[day] + amount > dailyRewardBudget) {
            emit DailyRewardSkipped(player, day, SkipReason.BudgetExhausted);
            return;
        }
        dailyRewardsEarned[player][day] += 1;
        dailyRewardsEarnedAmount[player][day] += amount;
        dailyBudgetSpent[day] += amount;
        emit DailyRewardEarned(player, day, amount);
    }

    /// Unclaimed earned rewards in the claim window ending today, summed over at most MAX_CLAIM_WINDOW_DAYS days.
    /// `oldestDay` is the earliest day with anything unclaimed (meaningful only when count > 0).
    function _claimable(address player, uint256 today)
        internal
        view
        returns (uint256 count, uint256 amount, uint256 oldestDay)
    {
        uint256 window = claimWindowDays;
        oldestDay = today;
        for (uint256 i = 0; i < window && i <= today; i++) {
            uint256 day = today - i;
            uint256 n = dailyRewardsEarned[player][day] - dailyRewardsClaimed[player][day];
            if (n == 0) continue;
            count += n;
            amount += dailyRewardsEarnedAmount[player][day] - dailyRewardsClaimedAmount[player][day];
            oldestDay = day;
        }
    }

    /// Marks every unclaimed reward in the window as claimed. Runs before the transfer.
    function _markClaimed(address player, uint256 today) internal {
        uint256 window = claimWindowDays;
        for (uint256 i = 0; i < window && i <= today; i++) {
            uint256 day = today - i;
            dailyRewardsClaimed[player][day] = dailyRewardsEarned[player][day];
            dailyRewardsClaimedAmount[player][day] = dailyRewardsEarnedAmount[player][day];
        }
    }

    function _awardXp(address player, uint256 score, uint256 comboMoves) internal {
        uint256 earned = score / 10;

        // 5-move combo: 5× this game's XP
        if (comboMoves >= COMBO_THRESHOLD) {
            earned *= COMBO_XP_MULTIPLIER;
        }

        // Spendable XP is the game's XP before any purchased boost, so G$ can't buy G$.
        uint256 spendable = earned;

        // Active XP boost: applies on top of combo
        XpBoost storage boost = xpBoost[player];
        if (boost.expiry > block.timestamp) {
            earned *= boost.multiplier;
        }

        xp[player] += earned;
        emit XpEarned(player, earned, xp[player]);

        if (spendable > 0) {
            uint256 total = spendableXp[player] + spendable;
            spendableXp[player] = total;
            emit SpendableXpCredited(player, spendable, total);
        }
    }

    function _updateStreak(address player) internal {
        uint256 last = lastPlayTimestamp[player];

        if (last == 0) {
            // First ever game
            streakCount[player] = 1;
        } else {
            uint256 elapsed = block.timestamp - last;

            if (elapsed < 24 hours) {
                // Multiple sessions same day — streak unchanged
            } else if (elapsed <= 48 hours) {
                // Played the next day — extend streak
                streakCount[player]++;
            } else {
                // Missed at least one day
                if (shieldCount[player] > 0) {
                    // Burn one shield from inventory — streak continues
                    shieldCount[player]--;
                    streakCount[player]++;
                } else {
                    // No shield — streak resets
                    streakCount[player] = 1;
                }
            }
        }

        lastPlayTimestamp[player] = block.timestamp;
        emit StreakUpdated(player, streakCount[player]);
    }

    function _payMilestoneRewards(uint32 highestTile) internal {
        // V7: switched off by initializeV7 (and by setMilestoneRewardsEnabled). Nothing is paid or checked while off.
        if (!milestoneRewardsEnabled) return;
        // V6: Verification gate moved here. Only verified humans receive G$ rewards,
        // but anyone can submit scores.
        if (!identity.isWhitelisted(msg.sender)) return;

        uint8 claimed = claimedMilestones[msg.sender];

        // Only mark a milestone claimed once the reward is actually paid, so a
        // dry/unset treasury doesn't permanently burn the player's reward — it
        // will pay out on a later submission once the treasury is funded.
        if (highestTile >= 2048 && (claimed & MILESTONE_2048) == 0) {
            if (_sendReward(2048, REWARD_2048)) claimedMilestones[msg.sender] |= MILESTONE_2048;
        }
        if (highestTile >= 1024 && (claimed & MILESTONE_1024) == 0) {
            if (_sendReward(1024, REWARD_1024)) claimedMilestones[msg.sender] |= MILESTONE_1024;
        }
        if (highestTile >= 512 && (claimed & MILESTONE_512) == 0) {
            if (_sendReward(512, REWARD_512)) claimedMilestones[msg.sender] |= MILESTONE_512;
        }
        if (highestTile >= 256 && (claimed & MILESTONE_256) == 0) {
            if (_sendReward(256, REWARD_256)) claimedMilestones[msg.sender] |= MILESTONE_256;
        }
    }

    /// Sends a milestone reward, returning true only if it was actually paid.
    /// All external token interaction is wrapped in try/catch so a broken,
    /// unset, or paused G$ token can NEVER revert score submission — the score,
    /// XP and leaderboard still record even when the reward can't be paid.
    function _sendReward(uint32 milestone, uint256 amount) internal returns (bool) {
        try gDollar.balanceOf(address(this)) returns (uint256 bal) {
            // Only free G$ pays rewards: G$ reserved for conversion weeks belongs to the converters.
            uint256 reserved = conversionReserved;
            if (bal >= reserved && bal - reserved >= amount) {
                try gDollar.transfer(msg.sender, amount) returns (bool ok) {
                    if (ok) {
                        emit RewardPaid(msg.sender, milestone, amount);
                        return true;
                    }
                } catch { /* transfer failed — leave unclaimed */ }
            }
        } catch { /* token has no code / reverted — leave unclaimed */ }
        return false;
    }

    function _updateLeaderboard(address player, uint256 score, uint32 highestTile) internal {
        // First pass: check if player already exists and only update if score is higher
        for (uint8 i = 0; i < 10; i++) {
            if (_leaderboard[i].player == player) {
                if (score > _leaderboard[i].score) {
                    _leaderboard[i] = LeaderboardEntry({
                        player:      player,
                        score:       score,
                        highestTile: highestTile
                    });
                }
                return; // Player found — done, never add them twice
            }
        }

        // Second pass: player not in leaderboard, find slot for new entry
        uint8 lowestIdx  = 0;
        bool  foundEmpty = false;

        for (uint8 i = 0; i < 10; i++) {
            if (_leaderboard[i].player == address(0)) {
                lowestIdx  = i;
                foundEmpty = true;
                break;
            }
            if (_leaderboard[i].score < _leaderboard[lowestIdx].score) {
                lowestIdx = i;
            }
        }

        if (foundEmpty || score > _leaderboard[lowestIdx].score) {
            _leaderboard[lowestIdx] = LeaderboardEntry({
                player:      player,
                score:       score,
                highestTile: highestTile
            });
        }
    }
}
