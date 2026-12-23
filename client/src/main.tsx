/**
 * ============================================================
 * © 2025 Titan Zero Private Limited
 * Original Author: BTPL Engineering Team
 * Website: https://diploy.in
 * Contact: cs@diploy.in
 *
 * Licensed under the MIT License. See the LICENSE file at the repository root.
 * Copyright (c) Titan Zero.
 * ============================================================
 */
import * as React from "react";
import * as ReactDOM from "react-dom";
import { createRoot } from "react-dom/client";
import * as TanStackReactQuery from "@tanstack/react-query";
import * as ReactI18next from "react-i18next";
import App from "./App";
import "./index.css";
import { registerServiceWorker } from "./lib/pwa";
import './i18n';

// Expose React globally for plugin bundles
(window as any).React = React;
(window as any).ReactDOM = ReactDOM;

// Expose TanStack Query globally for plugin bundles
(window as any).TanStackReactQuery = TanStackReactQuery;

// Expose react-i18next globally for plugin bundles
// This allows plugins to share the host app's i18n instance and translations
(window as any).__AGENTLABS_REACT_I18NEXT__ = ReactI18next;

createRoot(document.getElementById("root")!).render(<App />);

// Installable app shell (#788): production over https only; failure leaves the app unchanged.
window.addEventListener("load", () => { void registerServiceWorker(import.meta.env.PROD); });
