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
const scale: Variants = {
  hidden: { opacity: 0, scale: 0.95 },
  visible: { opacity: 1, scale: 1 },
  exit: { opacity: 0, scale: 0.95 },
};

const staggerContainer: Variants = {
  hidden: { opacity: 0 },
  visible: {
    opacity: 1,
    transition: {
      staggerChildren: 0.05,
    },
  },
};

const staggerItem: Variants = {
  hidden: { opacity: 0, y: 10 },
  visible: { opacity: 1, y: 0 },
};

const springTransition: Transition = {
  type: 'spring',
  stiffness: 400,
  damping: 30,
};

const smoothTransition: Transition = {
  duration: 0.3,
  ease: [0.4, 0, 0.2, 1] as const,
};

// Motion components
interface MotionDivProps extends HTMLMotionProps<'div'> {
  children?: ReactNode;
}

const MotionDiv = ({ className, ...props }: MotionDivProps) => (
  <m.div className={cn(className)} {...props} />
);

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

// Re-export AnimatePresence for convenience. `m` is aliased as `motion` so
// existing `motion.div` call sites keep working — under LazyMotion the `m.*`
// components are the lightweight versions; importing the full `motion.*` from
// framer-motion directly would pull the eager runtime back into the bundle.
export { AnimatePresence, m as motion };
