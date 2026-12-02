"use strict";

function isBracketedNumber(item) {
  return /^\[\d{1,2}\]$/.test(String(item.text || ""));
}

function hasAllocationCoordinates(item, pageWidth = item.pageWidth) {
  return Number.isFinite(item.x) && Number.isFinite(pageWidth) && pageWidth > 0;
}

function isSourceMarkAllocation(item, pageItems, pageWidth = item.pageWidth) {
  if (!isBracketedNumber(item) || !hasAllocationCoordinates(item, pageWidth) || item.x < pageWidth * 0.82) {
    return false;
  }
  const value = Number(item.text.slice(1, -1));
  const sourceRow = pageItems.filter(peer => peer !== item && peer.pageNumber === item.pageNumber
    && isBracketedNumber(peer) && Number.isFinite(peer.x) && Math.abs(peer.y - item.y) <= 3);
  const followsIndex = sourceRow.some(peer => {
    const delta = value - Number(peer.text.slice(1, -1));
    const gap = item.x - peer.x;
    return Math.abs(delta) === 1 && Math.sign(gap) === Math.sign(delta) && Math.abs(gap) <= 50
      && (peer.blockIndex === item.blockIndex || sourceRow.some(neighbor =>
        Number(neighbor.text.slice(1, -1)) === value - 2 * delta
        && Math.sign(item.x - neighbor.x) === Math.sign(delta)));
  });
  return !followsIndex;
}

module.exports = { isBracketedNumber, hasAllocationCoordinates, isSourceMarkAllocation };
