import { Router, type IRouter } from "express";
import healthRouter from "./health";
import playersRouter from "./players";
import teamsRouter from "./teams";
import gamesRouter from "./games";
import highlightsRouter from "./highlights";
import lowlightsRouter from "./lowlights";
import importRouter from "./import";
import storageRouter from "./storage";
import liveRouter from "./live";
import billingRouter from "./billing";
import musicRouter from "./music";
import youtubeRouter from "./youtube";
import feedbackRouter from "./feedback";
import purchaseEventsRouter from "./purchase-events";
import adsAttributionRouter from "./ads-attribution";
import usersRouter from "./users";

const router: IRouter = Router();

router.use(healthRouter);
router.use(playersRouter);
router.use(teamsRouter);
router.use(gamesRouter);
router.use(highlightsRouter);
router.use(lowlightsRouter);
router.use(importRouter);
router.use(storageRouter);
router.use(liveRouter);
router.use(billingRouter);
router.use(musicRouter);
router.use(youtubeRouter);
router.use(feedbackRouter);
router.use(purchaseEventsRouter);
router.use(adsAttributionRouter);
router.use(usersRouter);

export default router;
