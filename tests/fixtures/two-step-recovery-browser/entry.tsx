// Test-only mounted production login and two-step components with mocked loopback APIs.
import React from "react";
import { createRoot } from "react-dom/client";
import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import { QueryClientProvider } from "@tanstack/react-query";
import { ThemeProvider } from "../../../client/src/components/ThemeProvider";
import { BrandingProvider } from "../../../client/src/components/BrandingProvider";
import { queryClient } from "../../../client/src/lib/queryClient";
import LoginPage from "../../../client/src/pages/LoginPage";
import TwoStepSignIn from "../../../client/src/pages/TwoStepSignIn";

void i18n.use(initReactI18next).init({ lng: "en", fallbackLng: "en", resources: { en: { translation: {} } } }).then(() => {
  const component = location.pathname === "/login" ? <LoginPage /> :
    location.pathname === "/two-step" ? <TwoStepSignIn /> : <p data-testid="verified-redirect">Verified redirect</p>;
  createRoot(document.getElementById("root")!).render(
    <QueryClientProvider client={queryClient}><ThemeProvider><BrandingProvider>{component}</BrandingProvider></ThemeProvider></QueryClientProvider>,
  );
});
