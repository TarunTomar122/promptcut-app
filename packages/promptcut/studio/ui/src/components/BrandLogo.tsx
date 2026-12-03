import mark from './promptcut-mark.svg';

export function BrandLogo({ size = 18 }: { size?: number }) {
  return <img width={size} height={size} src={mark} className="block shrink-0" alt="Promptcut" />;
}
