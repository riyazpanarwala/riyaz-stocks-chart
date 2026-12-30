"use client";

import { useState, useEffect, useCallback, useTransition } from "react";
import { motion } from "framer-motion";
import { FiLock, FiShield, FiKey, FiEye, FiEyeOff } from "react-icons/fi";
import OptionChain from "../../components/OptionChainNew/index.jsx";
import AppNavbar from "../../components/AppNavbar";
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
  const [showPassword, setShowPassword] = useState(false);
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

  if (isCheckingAuth) {
    return (
      <div className="briefing-page">
        <AppNavbar title="Panarwala Option Chain" />
      </div>
    );
  }

  if (!isAuthenticated) {
    return (
      <div className="briefing-page">
        <AppNavbar title="Panarwala Option Chain" />

        <div className="briefing-lock-screen">
          <motion.div
            initial={{ opacity: 0, scale: 0.95 }}
            animate={{ opacity: 1, scale: 1 }}
            className="lock-card"
          >
            <div className="lock-icon-badge">
              <FiShield size={28} />
            </div>
            <h2 className="lock-title">Protected Option Chain</h2>
            <p className="lock-subtitle">
              Enter your access passcode to view live NSE/BSE option chain analytics, OI buildup, PCR, Max Pain, and signals.
            </p>

            <form onSubmit={handlePasscodeSubmit}>
              <div className="lock-input-wrap">
                <FiKey className="lock-field-icon" size={16} />
                <input
                  type={showPassword ? "text" : "password"}
                  placeholder="Enter access passcode…"
                  value={passcode}
                  onChange={(e) => setPasscode(e.target.value)}
                  autoFocus
                  required
                />
                <button
                  type="button"
                  className="lock-eye-btn"
                  onClick={() => setShowPassword((p) => !p)}
                  title={showPassword ? "Hide passcode" : "Show passcode"}
                >
                  {showPassword ? <FiEyeOff size={16} /> : <FiEye size={16} />}
                </button>
              </div>

              {authError && <div className="lock-error-msg">{authError}</div>}

              <button
                type="submit"
                className="lock-submit-btn"
                disabled={isVerifying || !passcode.trim()}
              >
                {isVerifying ? "Verifying…" : "Unlock Option Chain"}
              </button>
            </form>
          </motion.div>
        </div>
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
          title="Lock Session"
        >
          <FiLock size={12} /> Lock
        </button>
      </AppNavbar>
      <h1
        className="sr-only"
        style={{
          position: "absolute",
          width: "1px",
          height: "1px",
          padding: "0",
          margin: "-1px",
          overflow: "hidden",
          clip: "rect(0, 0, 0, 0)",
          whiteSpace: "nowrap",
          borderWidth: "0",
        }}
      >
        Live NSE Option Chain Analysis &amp; Open Interest Data
      </h1>
      <OptionChain />
    </div>
  );
}
