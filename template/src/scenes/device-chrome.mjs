/** @param {number} screenWidth @param {number} topBezel */
export function phoneEarpiece(screenWidth, topBezel) {
  return { top: topBezel * 0.25, width: screenWidth * 0.16, height: topBezel * 0.5 };
}
