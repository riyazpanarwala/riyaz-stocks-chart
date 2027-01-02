"use client";

import React, { useState } from "react";
import { motion } from "framer-motion";
import { FiShield, FiKey, FiEye, FiEyeOff, FiAlertTriangle } from "react-icons/fi";
import styles from "./PasscodeGate.module.scss";

export default function PasscodeGate({
  isChecking = false,
  loadingText = "Verifying access permissions...",
  title = "Protected Area",
  subtitle = "Enter your access passcode to continue.",
  buttonLabel = "Unlock",
  passcode = "",
  onPasscodeChange,
  onSubmit,
  error = "",
  isSubmitting = false,
  hint = "Protected by secure 30-day session authentication.",
}) {
  const [showPassword, setShowPassword] = useState(false);

  if (isChecking) {
    return (
      <div className={styles.wrapper}>
        <div className={styles.loading} role="status" aria-live="polite">
          <div className={styles.spinner} aria-hidden="true" />
          <p>{loadingText}</p>
        </div>
      </div>
    );
  }

  return (
    <div className={styles.wrapper}>
      <motion.div
        initial={{ opacity: 0, scale: 0.96 }}
        animate={{ opacity: 1, scale: 1 }}
        transition={{ duration: 0.18 }}
        className={styles.card}
      >
        <div className={styles.iconBadge} aria-hidden="true">
          <FiShield size={28} />
        </div>
        <h2 className={styles.title}>{title}</h2>
        <p className={styles.subtitle}>{subtitle}</p>

        <form onSubmit={onSubmit} className={styles.form}>
          <div className={styles.inputWrap}>
            <FiKey className={styles.fieldIcon} size={16} aria-hidden="true" />
            <input
              type={showPassword ? "text" : "password"}
              className={styles.input}
              placeholder="Enter access passcode…"
              aria-label="Access passcode"
              value={passcode}
              onChange={(e) => onPasscodeChange?.(e.target.value)}
              autoFocus
              required
              disabled={isSubmitting}
            />
            <button
              type="button"
              className={styles.eyeBtn}
              onClick={() => setShowPassword((prev) => !prev)}
              aria-label={showPassword ? "Hide passcode" : "Show passcode"}
              title={showPassword ? "Hide passcode" : "Show passcode"}
            >
              {showPassword ? <FiEyeOff size={16} /> : <FiEye size={16} />}
            </button>
          </div>

          {error && (
            <div className={styles.error} role="alert">
              <FiAlertTriangle size={14} aria-hidden="true" />
              <span>{error}</span>
            </div>
          )}

          <button
            type="submit"
            className={styles.submitBtn}
            disabled={isSubmitting || !passcode.trim()}
          >
            {isSubmitting ? "Verifying…" : buttonLabel}
          </button>
        </form>

        {hint && <div className={styles.hint}>{hint}</div>}
      </motion.div>
    </div>
  );
}
