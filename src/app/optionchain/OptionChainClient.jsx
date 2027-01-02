"use client";

import { useState, useEffect, useCallback, useTransition } from "react";
import { FiLock } from "react-icons/fi";
import OptionChain from "../../components/OptionChainNew/index.jsx";
import AppNavbar from "../../components/AppNavbar";
import PasscodeGate from "../../components/PasscodeGate/PasscodeGate.jsx";
import {
  checkScreenerAccessAction,
  verifyScreenerAccessAction,
  lockScreenerAccessAction,
} from "../actions/screenerAuth.js";
import "../briefing/Briefing.scss";

export default function OptionChainClient() {
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [isCheckingAuth, setIsCheckingAuth] = useState(true);
  const [passcode, setPasscode] = useState("");
  const [authError, setAuthError] = useState("");
  const [isVerifying, startVerifyTransition] = useTransition();

  const checkAuth = useCallback(async () => {
    setIsCheckingAuth(true);
    try {
      const res = await checkScreenerAccessAction();
      setIsAuthenticated(Boolean(res?.authenticated));
    } catch {
      setIsAuthenticated(false);
    } finally {
      setIsCheckingAuth(false);
    }
  }, []);

  useEffect(() => {
    checkAuth();
  }, [checkAuth]);

  const handlePasscodeSubmit = (e) => {
    e.preventDefault();
    setAuthError("");

    startVerifyTransition(async () => {
      const res = await verifyScreenerAccessAction(passcode);
      if (res?.success) {
        setIsAuthenticated(true);
        setPasscode("");
      } else {
        setAuthError(res?.error || "Invalid passcode.");
      }
    });
  };

  const handleLock = async () => {
    await lockScreenerAccessAction();
    setIsAuthenticated(false);
    setPasscode("");
    setAuthError("");
  };

  if (isCheckingAuth || !isAuthenticated) {
    return (
      <div className="briefing-page">
        <AppNavbar title="Panarwala Option Chain" />
        <PasscodeGate
          isChecking={isCheckingAuth}
          loadingText="Verifying option chain access…"
          title="Protected Option Chain"
          subtitle="Enter your access passcode to view live NSE/BSE option chain analytics, OI buildup, PCR, Max Pain, and signals."
          buttonLabel="Unlock Option Chain"
          passcode={passcode}
          onPasscodeChange={(val) => {
            setPasscode(val);
            if (authError) setAuthError("");
          }}
          onSubmit={handlePasscodeSubmit}
          error={authError}
          isSubmitting={isVerifying}
        />
      </div>
    );
  }

  return (
    <div>
      <AppNavbar title="Panarwala Option Chain">
        <button
          type="button"
          onClick={handleLock}
          className="nav-lock-btn"
          aria-label="Lock Session"
          title="Lock Session"
        >
          <FiLock size={12} /> Lock
        </button>
      </AppNavbar>
      <h1 className="sr-only">
        Live NSE Option Chain Analysis &amp; Open Interest Data
      </h1>
      <OptionChain />
    </div>
  );
}
