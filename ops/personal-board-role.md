# Persoonlijke bestuursrol naast de toegangsrol

Een account kan zijn bestaande toegangsrol behouden en daarnaast één persoonlijke
bestuursrol krijgen: voorzitter, secretaris, bestuurslid of commissielid. De
clubfunctie in het persoonsdossier blijft een afzonderlijke registratie.

De persoonlijke bestuursrol staat in `cms_memberships.board_role`. Migratie
`0033_personal_board_role` voegt alleen de nullable kolom en een waardencontrole
toe. Bestaande accounts krijgen geen automatische bestuursrol. De normale
Drizzle-migratie- en productieprocedure blijven leidend.

Alleen een actuele, clubbrede beheerder kan deze persoonlijke rol wijzigen via
accountbeheer. Een toekenning vereist een gekoppelde actieve persoon en een
clubbrede toegangsrol. Een strijdige bestuursrol in de bestaande toegangsrol wordt
geweigerd. Bestaande rollen met expliciete bestuursrechten blijven werken.

De server leest de rol bij elke autorisatie opnieuw. De extra bevoegdheden zijn
beperkt tot Bestuur bekijken en de gekozen persoonlijke workflowrol. De
accountrol, bescherming van de laatste beheerder en rechten in andere modules
blijven behouden. Alleen Beheerder zijn geeft geen persoonlijke bestuursrol.

Accountwijzigingen trekken bestaande sessies in en leggen de wijziging vast in
de audit. Na het aanpassen van het eigen account toont accountbeheer een
bevestiging met een link om opnieuw in te loggen. De bestuurswerkruimte gebruikt
ook voor personenlijsten en herhaalde opdrachten de actuele rol.
