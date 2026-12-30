import React from "react";
import { List } from "react-window";

const OPTION_HEIGHT = 50;
const ROWS = 6;

const MenuRow = ({ index, style, items }) => (
  <div style={style}>{items[index]}</div>
);

const MenuList = ({ options, children, getValue }) => {
  const [value] = getValue();
  const initialOffset =
    options.indexOf(value) !== -1
      ? Array.isArray(children) && children.length >= ROWS
        ? options.indexOf(value) >= ROWS
          ? options.indexOf(value) * OPTION_HEIGHT - OPTION_HEIGHT * 5
          : 0
        : 0
      : 0;

  return Array.isArray(children) ? (
    <List
      style={{
        height:
          children.length >= ROWS
            ? OPTION_HEIGHT * ROWS
            : children.length * OPTION_HEIGHT,
      }}
      rowCount={children.length}
      rowHeight={OPTION_HEIGHT}
      defaultScrollOffset={initialOffset}
      rowComponent={MenuRow}
      rowProps={{ items: children }}
    />
  ) : (
    <div>{children}</div>
  );
};

export default MenuList;
