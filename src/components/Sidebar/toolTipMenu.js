import React, { useState } from "react";

const TooltipSubMenu = ({ styles, tooltipObj, onClick, emptyText = "No items" }) => {
  const [isOpen, setIsOpen] = useState(false);
  const { name, icon, subMenu = [] } = tooltipObj;
  const activeCount = subMenu.filter((v) => v.isActive).length;

  return (
    <div
      className={styles.button}
      style={{ position: "relative", flexDirection: "column", alignItems: "flex-start" }}
      onClick={() => setIsOpen((prev) => !prev)}
    >
      {/* Button row */}
      <div style={{ display: "flex", alignItems: "center", gap: 10, width: "100%" }}>
        {icon}
        <span>{name}</span>
        {activeCount > 0 && (
          <span
            style={{
              marginLeft: "auto",
              fontSize: 10,
              fontWeight: 600,
              padding: "1px 6px",
              borderRadius: 999,
              background: "rgba(56, 189, 248, 0.18)",
              color: "#38bdf8",
              lineHeight: 1.4,
            }}
          >
            {activeCount}
          </span>
        )}
        <span style={{ marginLeft: activeCount > 0 ? 4 : "auto", fontSize: 10, opacity: 0.6 }}>
          {isOpen ? "▲" : "▼"}
        </span>
      </div>

      {/* Inline accordion */}
      {isOpen && (
        <div
          style={{
            width: "100%",
            marginTop: 4,
            borderTop: "1px solid rgba(255,255,255,0.08)",
          }}
          onClick={(e) => e.stopPropagation()}
        >
          {subMenu.length === 0 ? (
            <div
              style={{
                padding: "8px 10px",
                fontSize: 12,
                opacity: 0.55,
              }}
            >
              {emptyText}
            </div>
          ) : (
            subMenu.map((v) => (
              <div
                className={`${styles.tooltipItem} ${v.isActive ? styles.active : ""}`}
                onClick={(e) => {
                  onClick(e, v.id ?? v);
                }}
                key={v.id ?? v.value ?? v.label ?? v.name}
              >
                {v.name || v.label}
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
};

export default TooltipSubMenu;
