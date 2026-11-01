# M12Finder

Page web statique : on charge un GeoJSON de points, et pour chaque point elle affiche la vue
[Panoramax](https://panoramax.fr) la plus récente qui regarde vers ce point.

## Utilisation

1. Ouvrir `index.html` dans un navigateur (en local, ou via GitHub Pages ou tout autre hébergement statique).
2. Glisser le fichier `.geojson` dans la zone prévue, ou le choisir avec le bouton.
3. Cliquer sur **Rechercher les vues**.

Pour chaque point, la liste affiche une miniature, la date de prise de vue, la distance et le cap entre la
photo et le point. Le lien **Ouvrir** lance la visionneuse Panoramax sur la photo, orientée vers le point.
Les boutons ◀ ▶ font défiler les autres vues trouvées (de la plus récente à la plus ancienne). Si la plus
récente est masquée, par exemple par un véhicule, on peut ainsi en choisir une autre.
**Exporter CSV** enregistre la vue choisie pour chaque point.

Le bouton **Marquer traité** de chaque ligne signale qu'un point a été traité. La ligne passe alors en
vert, et le compteur « N / total traités » est mis à jour. Un nouveau clic retire la marque. Ces marques
sont enregistrées dans le navigateur, par nom de fichier et selon les coordonnées du point. Elles sont donc
conservées si l'on recharge la page, le même fichier ou si l'on relance une recherche. Elles figurent aussi
dans la colonne `traite` du CSV exporté.

## Fonctionnement

Pour chaque point, la page appelle `GET {API}/search` avec :

- `place_position=lon,lat` : l'API ne renvoie que les photos 360° ou celles qui regardent vers ce point ;
- `place_distance=min-max` : distance entre la photo et le point (2 à 20 m par défaut) ;
- `place_fov_tolerance` : écart angulaire accepté entre l'axe de la photo et le point (60° par défaut,
  ignoré pour les photos 360°) ;
- `sortby=-ts` : les plus récentes d'abord. Si l'instance refuse ce paramètre, le tri se fait dans la page ;
- `datetime` (facultatif) : ne garde que les photos prises après la date choisie.

Les vues sont classées par date de prise de vue décroissante. Pour une même journée, la photo la plus
proche passe en premier.

### Orientation des panneaux (facultatif)

Si les points ont un champ d'orientation (par exemple `angles_nord_panneaux`, en degrés depuis le nord),
l'option **Face visible** fait passer en premier les photos prises du côté de la face du panneau.
L'option choisie dit dans quel sens lire cet angle. Si aucune photo n'est du bon côté, la plus récente
est affichée quand même, avec un avertissement.

## Format d'entrée

GeoJSON en WGS84 (EPSG:4326), géométries `Point` ou `MultiPoint`. Les autres géométries sont ignorées.
