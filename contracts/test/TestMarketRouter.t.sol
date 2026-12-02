// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Test} from "forge-std/Test.sol";
import {TestToken} from "../testnet/TestToken.sol";
import {TestPriceFeed} from "../testnet/TestPriceFeed.sol";
import {TestMarketRouter} from "../testnet/TestMarketRouter.sol";

/// The testnet market router charges the platform fee in USDC only and pays it to the fee wallet in the same transaction.
contract TestMarketRouterTest is Test {
    TestToken usdc;
    TestToken tbtc;
    TestToken teth;
    TestPriceFeed usdcFeed;
    TestPriceFeed btcFeed;
    TestPriceFeed ethFeed;
    TestMarketRouter router;
    address trader = address(0xBEEF);
    address feeWallet = address(0xFEE);

    function setUp() public {
        usdc = new TestToken("USD Coin", "USDC", 6, 1_000e6, address(this));
        tbtc = new TestToken("Test BTC", "tBTC", 8, 1e8, address(this));
        teth = new TestToken("Test ETH", "tETH", 18, 1e18, address(this));
        usdcFeed = new TestPriceFeed("USDC / USD", 1e8);
        btcFeed = new TestPriceFeed("tBTC / USD", 100_000e8);
        ethFeed = new TestPriceFeed("tETH / USD", 2_000e8);
        router = new TestMarketRouter(address(this), address(usdc));
        router.setFeed(address(usdc), address(usdcFeed));
        router.setFeed(address(tbtc), address(btcFeed));
        router.setFeed(address(teth), address(ethFeed));
        router.setFee(feeWallet, 10); // 0.10%
        // Liquidity: the router pays outputs from its own balance. The test contract is the admin and so the minter.
        usdc.mint(address(router), 10_000e6);
        tbtc.mint(address(router), 10e8);
        teth.mint(address(router), 100e18);
        usdc.mint(trader, 1_000e6);
        tbtc.mint(trader, 1e8);
        teth.mint(trader, 10e18);
        vm.startPrank(trader);
        usdc.approve(address(router), type(uint256).max);
        tbtc.approve(address(router), type(uint256).max);
        teth.approve(address(router), type(uint256).max);
        vm.stopPrank();
    }

    function test_BuyingACoin_FeeIsTakenInUsdcFromTheInput_AndPaidToTheFeeWallet() public {
        vm.prank(trader);
        uint256 out = router.swapExactIn(address(usdc), address(tbtc), 5e6); // 5 USDC
        assertEq(usdc.balanceOf(feeWallet), 5_000, "0.10% of 5 USDC, in USDC");
        assertEq(tbtc.balanceOf(feeWallet), 0, "no coin goes to the fee wallet");
        assertEq(out, (4_995_000 * 1e8) / 100_000e6, "output is for the 4.995 USDC that was swapped");
        assertEq(tbtc.balanceOf(trader), 1e8 + out);
        assertEq(usdc.balanceOf(trader), 1_000e6 - 5e6);
    }

    function test_SellingACoin_FeeIsTakenInUsdcFromTheOutput() public {
        vm.prank(trader);
        uint256 out = router.swapExactIn(address(tbtc), address(usdc), 1e6); // 0.01 BTC = 1,000 USDC
        assertEq(usdc.balanceOf(feeWallet), 1_000_000, "0.10% of 1,000 USDC");
        assertEq(out, 999_000_000);
        assertEq(tbtc.balanceOf(feeWallet), 0);
    }

    function test_ASwapWithNoUsdcSide_PaysNoFee() public {
        vm.prank(trader);
        router.swapExactIn(address(teth), address(tbtc), 1e18);
        assertEq(usdc.balanceOf(feeWallet), 0);
        assertEq(teth.balanceOf(feeWallet), 0);
        assertEq(tbtc.balanceOf(feeWallet), 0);
    }

    function test_QuoteMatchesWhatIsPaid_AndReportsTheFee() public {
        (uint256 q, uint256 fee) = router.quoteWithFee(address(usdc), address(teth), 100e6);
        assertEq(fee, 100_000);
        assertEq(router.quote(address(usdc), address(teth), 100e6), q);
        uint256 before = teth.balanceOf(trader);
        vm.prank(trader);
        uint256 out = router.swapExactIn(address(usdc), address(teth), 100e6);
        assertEq(out, q);
        assertEq(teth.balanceOf(trader) - before, q);
    }

    function test_FeeOff_NothingIsPaid() public {
        router.setFee(address(0), 0);
        vm.prank(trader);
        router.swapExactIn(address(usdc), address(tbtc), 5e6);
        assertEq(usdc.balanceOf(feeWallet), 0);
    }

    function test_OnlyTheAdminSetsFeeAndFeeds_FeeIsCapped_AndNeedsAReceiver() public {
        vm.startPrank(trader);
        vm.expectRevert(TestMarketRouter.NotAdmin.selector);
        router.setFee(trader, 1);
        vm.expectRevert(TestMarketRouter.NotAdmin.selector);
        router.setFeed(address(usdc), address(usdcFeed));
        vm.stopPrank();
        vm.expectRevert(TestMarketRouter.FeeTooHigh.selector);
        router.setFee(feeWallet, 101);
        vm.expectRevert(TestMarketRouter.ReceiverNotSet.selector);
        router.setFee(address(0), 5);
    }

    function test_ShortLiquidityReverts() public {
        // 2,000,000 USDC would need 20 BTC and the router holds 10.
        usdc.mint(trader, 2_000_000e6);
        vm.prank(trader);
        vm.expectRevert();
        router.swapExactIn(address(usdc), address(tbtc), 2_000_000e6);
    }
}
