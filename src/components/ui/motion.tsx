import {
  AnimatePresence,
  domAnimation,
  type HTMLMotionProps,
  LazyMotion,
  MotionConfig,
  m,
  type Transition,
  type Variants,
} from 'framer-motion';
import type { ReactNode } from 'react';

import { cn } from '@/lib/shared/utils';

/**
 * App-root motion provider. `m.*` components render nothing animated until
 * LazyMotion supplies the (code-split) domAnimation feature bundle — this keeps
 * the full `motion.*` runtime out of the entry chunk. MotionConfig mirrors the
 * user's OS reduced-motion preference for all framer-driven animation (CSS
 * animations are already covered by the global media query in globals.css).
 */
export function MotionProvider({ children }: { children: ReactNode }) {
  return (
    <LazyMotion features={domAnimation}>
      <MotionConfig reducedMotion="user">{children}</MotionConfig>
    </LazyMotion>
  );
}

// Animation variants for common patterns
export const fadeIn: Variants = {
  hidden: { opacity: 0 },
  visible: { opacity: 1 },
  exit: { opacity: 0 },
};

export const slideUp: Variants = {
  hidden: { opacity: 0, y: 20 },
  visible: { opacity: 1, y: 0 },
  exit: { opacity: 0, y: -20 },
};

export const slideDown: Variants = {
  hidden: { opacity: 0, y: -20 },
  visible: { opacity: 1, y: 0 },
  exit: { opacity: 0, y: 20 },
};

export const slideLeft: Variants = {
  hidden: { opacity: 0, x: 20 },
  visible: { opacity: 1, x: 0 },
  exit: { opacity: 0, x: -20 },
};

export const slideRight: Variants = {
  hidden: { opacity: 0, x: -20 },
  visible: { opacity: 1, x: 0 },
  exit: { opacity: 0, x: 20 },
};

export const scale: Variants = {
  hidden: { opacity: 0, scale: 0.95 },
  visible: { opacity: 1, scale: 1 },
  exit: { opacity: 0, scale: 0.95 },
};

export const staggerContainer: Variants = {
  hidden: { opacity: 0 },
  visible: {
    opacity: 1,
    transition: {
      staggerChildren: 0.05,
    },
  },
};

export const staggerItem: Variants = {
  hidden: { opacity: 0, y: 10 },
  visible: { opacity: 1, y: 0 },
};

// Reusable transition presets
export const springTransition: Transition = {
  type: 'spring',
  stiffness: 400,
  damping: 30,
};

export const smoothTransition: Transition = {
  duration: 0.3,
  ease: [0.4, 0, 0.2, 1] as const,
};

export const fastTransition: Transition = {
  duration: 0.15,
  ease: 'easeOut' as const,
};

// Motion components
interface MotionDivProps extends HTMLMotionProps<'div'> {
  children?: ReactNode;
}

export const MotionDiv = ({ className, ...props }: MotionDivProps) => (
  <m.div className={cn(className)} {...props} />
);

interface FadeProps extends MotionDivProps {
  show?: boolean;
}

export const Fade = ({ show = true, children, ...props }: FadeProps) => (
  <AnimatePresence>
    {show && (
      <MotionDiv
        initial="hidden"
        animate="visible"
        exit="exit"
        variants={fadeIn}
        transition={smoothTransition}
        {...props}
      >
        {children}
      </MotionDiv>
    )}
  </AnimatePresence>
);

interface SlideProps extends MotionDivProps {
  show?: boolean;
  direction?: 'up' | 'down' | 'left' | 'right';
}

export const Slide = ({ show = true, direction = 'up', children, ...props }: SlideProps) => {
  const variants = {
    up: slideUp,
    down: slideDown,
    left: slideLeft,
    right: slideRight,
  }[direction];

  return (
    <AnimatePresence>
      {show && (
        <MotionDiv
          initial="hidden"
          animate="visible"
          exit="exit"
          variants={variants}
          transition={smoothTransition}
          {...props}
        >
          {children}
        </MotionDiv>
      )}
    </AnimatePresence>
  );
};

interface ScaleProps extends MotionDivProps {
  show?: boolean;
}

export const Scale = ({ show = true, children, ...props }: ScaleProps) => (
  <AnimatePresence>
    {show && (
      <MotionDiv
        initial="hidden"
        animate="visible"
        exit="exit"
        variants={scale}
        transition={springTransition}
        {...props}
      >
        {children}
      </MotionDiv>
    )}
  </AnimatePresence>
);

// Stagger container for list animations
interface StaggerProps extends MotionDivProps {
  show?: boolean;
}

export const Stagger = ({ show = true, children, ...props }: StaggerProps) => (
  <AnimatePresence>
    {show && (
      <MotionDiv
        initial="hidden"
        animate="visible"
        exit="hidden"
        variants={staggerContainer}
        {...props}
      >
        {children}
      </MotionDiv>
    )}
  </AnimatePresence>
);

// Stagger item for use inside Stagger
export const StaggerItem = ({ children, ...props }: MotionDivProps) => (
  <MotionDiv variants={staggerItem} transition={smoothTransition} {...props}>
    {children}
  </MotionDiv>
);

interface HoverScaleProps extends MotionDivProps {
  scale?: number;
}

export const HoverScale = ({ scale: hoverScale = 1.02, children, ...props }: HoverScaleProps) => (
  <MotionDiv
    whileHover={{ scale: hoverScale }}
    whileTap={{ scale: 0.98 }}
    transition={fastTransition}
    {...props}
  >
    {children}
  </MotionDiv>
);

export const TapFeedback = ({ children, ...props }: MotionDivProps) => (
  <MotionDiv whileTap={{ scale: 0.97 }} transition={fastTransition} {...props}>
    {children}
  </MotionDiv>
);

export const PageTransition = ({ children, ...props }: MotionDivProps) => (
  <MotionDiv
    initial={{ opacity: 0, y: 10 }}
    animate={{ opacity: 1, y: 0 }}
    exit={{ opacity: 0, y: -10 }}
    transition={{ duration: 0.3, ease: [0.4, 0, 0.2, 1] }}
    {...props}
  >
    {children}
  </MotionDiv>
);

// Tab cross-fade variant
export const tabFade: Variants = {
  hidden: { opacity: 0 },
  visible: { opacity: 1, transition: { duration: 0.12, ease: 'easeOut' } },
  exit: { opacity: 0, transition: { duration: 0.08, ease: 'easeIn' } },
};

export const FadeTab = ({ children, ...props }: MotionDivProps) => (
  <MotionDiv initial="hidden" animate="visible" exit="exit" variants={tabFade} {...props}>
    {children}
  </MotionDiv>
);

// Re-export AnimatePresence for convenience. `m` is aliased as `motion` so
// existing `motion.div` call sites keep working — under LazyMotion the `m.*`
// components are the lightweight versions; importing the full `motion.*` from
// framer-motion directly would pull the eager runtime back into the bundle.
export { AnimatePresence, m as motion };
