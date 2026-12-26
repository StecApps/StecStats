import React from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Router, Route, Switch } from "wouter";
import RecordGame from "../../src/pages/record";
import { PendingVideoUploadRecoverer } from "../../src/signed-in-app";
import { Toaster } from "../../src/components/ui/toaster";
import { TooltipProvider } from "../../src/components/ui/tooltip";
import { backgroundUpload } from "../../src/lib/backgroundUpload";
import "../../src/index.css";

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={queryClient}>
    <TooltipProvider>
      <Router>
        <PendingVideoUploadRecoverer />
        <Switch>
          <Route path="/record"><RecordGame /></Route>
          <Route><h1>Stats saved — synthetic dashboard</h1>
            <button onClick={() => backgroundUpload.retry()}>Retry upload</button>
          </Route>
        </Switch>
        <Toaster />
      </Router>
    </TooltipProvider>
  </QueryClientProvider>,
);
