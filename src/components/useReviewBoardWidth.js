import { useEffect } from 'react';

// Shared review and online workspace measurement. Keep the review sizing rules identical.
export default function useReviewBoardWidth({ boardFrameRef, workspaceRef, active = true, hasLoadedGame = true, isCompactPractice = false, showPlayEvaluation = false, sidebarMode = 'overview', setBoardWidth }) {
  useEffect(() => {
    const node = boardFrameRef.current;
    if (!node || !active) return undefined;

    let frame = null;
    const update = () => {
      if (frame) {
        window.cancelAnimationFrame(frame);
      }
      frame = window.requestAnimationFrame(() => {
        const viewportWidth = typeof window !== 'undefined' ? Number(window.innerWidth) || 0 : 0;
        const frameWidth = node.clientWidth || 0;
        const mobileCap = Math.max(160, viewportWidth - 20);
        const viewportHeight = window.visualViewport ? window.visualViewport.height : window.innerHeight;
        const workspaceTop = workspaceRef.current ? Math.max(0, workspaceRef.current.getBoundingClientRect().top) : 80;
        // Reserve space for instructions, progress and touch controls before sizing the board.
        const practiceCap = Math.max(160, Math.floor(viewportHeight - workspaceTop - (isCompactPractice ? 148 : 230)));
        // Let the board use the viewport, reserving only the header and progress rail.
        const desktopCap = Math.max(320, (window.innerHeight || 850) - 145);

        const playEvalSpace = showPlayEvaluation ? (viewportWidth <= 720 ? 20 : 28) : 0;
        let nextWidth;
        if (viewportWidth && viewportWidth <= 1100) {
          const mobileWidth = (frameWidth || mobileCap) - playEvalSpace;
          nextWidth = Math.max(160, Math.min(mobileCap, mobileWidth, isCompactPractice || sidebarMode === 'moves' ? practiceCap : 620));
        } else {
          const reviewPanelWidth = viewportWidth >= 1700 ? 490 : viewportWidth >= 1500 ? 460 : 380;
          const workspaceWidth = node.closest('.workspace-main')?.clientWidth || viewportWidth;
          const sharedCap = Math.min(desktopCap - 30, viewportWidth - 520, workspaceWidth - reviewPanelWidth - 82);
          const desktopWidth = frameWidth ? Math.min(sharedCap, frameWidth - Math.max(30, playEvalSpace)) : sharedCap;
          nextWidth = Math.max(260, Math.min(desktopCap - 30, desktopWidth));
        }

        setBoardWidth(nextWidth);
      });
    };

    update();
    let observer = null;
    if (window.ResizeObserver) {
      observer = new window.ResizeObserver(update);
      observer.observe(node);
    }
    window.addEventListener('resize', update);
    if (window.visualViewport) window.visualViewport.addEventListener('resize', update);

    return () => {
      window.removeEventListener('resize', update);
      if (window.visualViewport) window.visualViewport.removeEventListener('resize', update);
      if (observer) observer.disconnect();
      if (frame) {
        window.cancelAnimationFrame(frame);
      }
    };
  }, [active, hasLoadedGame, isCompactPractice, showPlayEvaluation, sidebarMode, boardFrameRef, workspaceRef, setBoardWidth]);

}
