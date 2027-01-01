// Avertissement permanent (CRO-612) : non refermable, affiché par Layout sur les deux pages.
export default function BandeauConstruction() {
  return (
    <div role="alert" className="bg-sun-gold text-bg-primary px-4 py-3 text-center border-b-4 border-status-closed">
      <p className="font-outfit font-bold text-[1.625rem] sm:text-[2.25rem] leading-tight">
        ⚠️ SITE EN CONSTRUCTION
      </p>
      <p className="mt-1 text-base sm:text-lg font-semibold leading-snug">
        Les horaires affichés peuvent être faux. Nous déclinons toute responsabilité en cas d&apos;erreur.
      </p>
      <p className="mt-1 text-base sm:text-lg font-semibold leading-snug">
        Avant de sortir, appelez la capitainerie :{' '}
        <a href="tel:+33296498050" className="inline-block whitespace-nowrap text-[1.5rem] font-bold underline">
          02 96 49 80 50
        </a>
      </p>
    </div>
  );
}
