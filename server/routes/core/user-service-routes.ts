import type { Express, RequestHandler } from "express";
import flowAutomationRouter from "../../routes/flow-automation-routes";
import incomingConnectionsRouter from "../../routes/incoming-connections-routes";
import invoiceRouter from "../../routes/invoice-routes";
import audioRoutes from "../../routes/audio-routes";
import type { RouteContext } from "./shared";
import { registerBusinessWorkflowRoutes } from "./business-workflow-routes";
import { registerApiV1 } from "../../api/v1/index.ts";
import { registerPublicInvoiceRoutes } from "./public-invoice-routes";
import { registerCleaningScopeRoutes } from "./cleaning-scope-routes";
import { registerOfflineVisitRoutes } from "./offline-visit-routes";
import { registerAssignedVisitRoutes } from "./assigned-visit-routes";
import { registerWorkforceCompetencyRoutes } from "./workforce-competency-routes";

export function registerUserServiceRoutes(app: Express, deps: { routeContext: RouteContext }): void {
  const { routeContext } = deps;

  registerBusinessWorkflowRoutes(app);
  // Internal API v1 (#1407): versioned, documented resources over the same business stores.
  registerApiV1(app);
  registerPublicInvoiceRoutes(app);
  registerCleaningScopeRoutes(app);
  registerAssignedVisitRoutes(app);
  registerOfflineVisitRoutes(app);
  registerWorkforceCompetencyRoutes(app);

  // Audio upload routes
  app.use("/api/audio", audioRoutes);

  // Invoice routes (download, generate)
  app.use("/api/invoices", invoiceRouter);

  // Flow Automation routes
  // Use hybrid auth to allow both users and team members
  app.use("/api/flow-automation", routeContext.authenticateHybrid as unknown as import('express').RequestHandler, flowAutomationRouter);

  // Incoming Connections routes (links agents to phone numbers)
  app.use("/api/incoming-connections", incomingConnectionsRouter);
}
