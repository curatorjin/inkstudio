import React from 'react';
import type { LucideProps } from 'lucide-react';
import type { IconPackId } from '../types/appearance';
import { useIconPack } from './iconPack';
import { OLD_ART, PALETTE } from './oldArt';
import { SOLID_ART } from './solidArt';

export interface PackIconProps extends LucideProps {
  /** Draws the icon from this pack instead of the active one, for previews. */
  pack?: IconPackId;
}

export type PackIconComponent = React.ForwardRefExoticComponent<
  PackIconProps & React.RefAttributes<SVGSVGElement>
>;

type Paint = Pick<
  React.SVGProps<SVGPathElement>,
  'fill' | 'fillRule' | 'stroke' | 'strokeWidth' | 'opacity'
>;

function oldPaint(code: string): Paint {
  return {
    fill: PALETTE[code[0]],
    stroke: PALETTE[code[1]],
    strokeWidth: code.slice(2) || undefined,
  };
}

function solidPaint(code: string): Paint {
  const opacity = code[0].toLowerCase() === 'b' ? 0.5 : undefined;
  return code.length > 1
    ? { fill: 'none', stroke: 'currentColor', strokeWidth: code.slice(1), opacity }
    : { fill: 'currentColor', fillRule: 'evenodd', opacity };
}

function renderShape(
  shape: string,
  index: number,
  getPaint: (code: string) => Paint
): React.ReactElement {
  const split = shape.indexOf(':');
  const geometry = shape.slice(split + 1);
  const paint = getPaint(shape.slice(0, split));
  const numbers = () => geometry.slice(1).trim().split(/\s+/);
  if (geometry[0] === '@') {
    const [cx, cy, r] = numbers();
    return <circle {...paint} key={index} cx={cx} cy={cy} r={r} />;
  }
  if (geometry[0] === '#') {
    const [x, y, width, height, rx] = numbers();
    return <rect {...paint} key={index} x={x} y={y} width={width} height={height} rx={rx} />;
  }
  return <path {...paint} key={index} d={geometry} />;
}

function shapesOf(arts: Record<string, string>, getPaint: (code: string) => Paint) {
  const cache = new Map<string, React.ReactElement[]>();
  return (art: string): React.ReactElement[] => {
    let shapes = cache.get(art);
    if (!shapes) {
      shapes = arts[art].split('|').map((shape, index) => renderShape(shape, index, getPaint));
      cache.set(art, shapes);
    }
    return shapes;
  };
}

const oldShapes = shapesOf(OLD_ART, oldPaint);
const solidShapes = shapesOf(SOLID_ART, solidPaint);

export interface ArtIconProps
  extends Pick<React.SVGProps<SVGSVGElement>, 'className' | 'style'>,
    Record<`data-${string}`, unknown> {
  art: string;
  pack: IconPackId;
  size?: number | string;
}

/**
 * An icon of a pack drawn here: one of the old packs, where gray is the same artwork without its
 * colors, or the solid one in the color of the text.
 */
export const ArtIcon = React.forwardRef<SVGSVGElement, ArtIconProps & React.AriaAttributes>(
  ({ art, pack, className = '', size = 24, ...rest }, ref) =>
    pack === 'solid' ? (
      <svg
        aria-hidden="true"
        {...rest}
        ref={ref}
        xmlns="http://www.w3.org/2000/svg"
        viewBox="0 0 24 24"
        width={size}
        height={size}
        strokeLinecap="round"
        strokeLinejoin="round"
        data-icon-pack={pack}
        className={`ui-solid-icon ${className}`}
      >
        {solidShapes(art)}
      </svg>
    ) : (
      <svg
        aria-hidden="true"
        {...rest}
        ref={ref}
        xmlns="http://www.w3.org/2000/svg"
        viewBox="0 0 16 16"
        width={size}
        height={size}
        strokeLinejoin="round"
        data-icon-pack={pack}
        className={`ui-old-icon ${className}`}
      >
        {oldShapes(art)}
      </svg>
    )
);
ArtIcon.displayName = 'ArtIcon';

/** These show on and off by being filled, so the old artwork fades while they are off. */
const FILLED_WHEN_ON = new Set(['Star', 'Diamond']);

/** Joins an icon of the default pack with its artwork in the other packs. */
export function packIcon(name: string, Line: React.ElementType): PackIconComponent {
  const Icon = React.forwardRef<SVGSVGElement, PackIconProps>(({ pack: ownPack, ...props }, ref) => {
    const activePack = useIconPack();
    const pack = ownPack ?? activePack;
    if (pack === 'line') return <Line ref={ref} {...props} />;

    const { fill, stroke, color, strokeWidth, absoluteStrokeWidth, children, ...rest } = props;
    const isFilled =
      (fill !== undefined && fill !== 'none') || /\bfill-current\b/.test(props.className ?? '');
    if (pack === 'solid') {
      return (
        <ArtIcon
          {...(rest as Omit<ArtIconProps, 'art' | 'pack'>)}
          ref={ref}
          art={isFilled && SOLID_ART[`${name}On`] ? `${name}On` : name}
          pack={pack}
          style={color ? { color, ...props.style } : props.style}
        />
      );
    }

    const isOff = FILLED_WHEN_ON.has(name) && !isFilled;
    return (
      <ArtIcon
        {...(rest as Omit<ArtIconProps, 'art' | 'pack'>)}
        ref={ref}
        art={name}
        pack={pack}
        data-off={isOff ? 'true' : undefined}
      />
    );
  });
  Icon.displayName = name;
  return Icon;
}
