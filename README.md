# M12Finder

Page web statique : on charge un GeoJSON de points, et pour chaque point elle affiche la vue
[Panoramax](https://panoramax.fr) la plus récente qui regarde vers ce point.

## Utilisation

1. Ouvrir `index.html` dans un navigateur (en local, ou via GitHub Pages ou tout autre hébergement statique).
2. Glisser le fichier `.geojson` dans la zone prévue, ou le choisir avec le bouton.
3. Cliquer sur **Rechercher les vues**.

Pour chaque point, la liste affiche une miniature, la date de prise de vue, la distance et le cap entre la
photo et le point. Pour les photos 360°, la miniature est recadrée sur la direction du point (60° de champ
horizontal), à partir de l'image équirectangulaire. Le lien **Ouvrir** lance la visionneuse Panoramax
(par défaut `https://panoramax.ign.fr/`, modifiable dans les paramètres) sur la photo, orientée vers le point.
Les boutons ◀ ▶ font défiler les autres vues trouvées (de la plus récente à la plus ancienne). Si la plus
récente est masquée, par exemple par un véhicule, on peut ainsi en choisir une autre.
**Exporter CSV** enregistre la vue choisie pour chaque point.

Le bouton **Marquer traité** de chaque ligne signale qu'un point a été traité. La ligne passe alors en
vert, et le compteur « N / total traités » est mis à jour. Un nouveau clic retire la marque. Ces marques
sont enregistrées dans le navigateur, par nom de fichier et selon les coordonnées du point. Elles sont donc
conservées si l'on recharge la page, le même fichier ou si l'on relance une recherche. Elles figurent aussi
dans la colonne `traite` du CSV exporté.

Le menu **Thème**, en haut à droite, change les couleurs de l'interface : Bleu (par défaut), Vert, Violet,
Orange ou Sombre. Le choix est enregistré dans le navigateur et réappliqué à chaque ouverture de la page.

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

### Vue de face (orientation des panneaux)

Si les points ont un champ d'orientation (par exemple `angles_nord_panneaux`, en degrés depuis le nord),
la page privilégie les photos qui montrent la **face** du panneau :

- **Sens de l'angle** : en mode « Automatique », il est déduit du fichier. Les panonceaux posés sur des
  feux font face aux véhicules qui arrivent, donc leur face est tournée vers l'extérieur du carrefour. On
  compare l'angle de chaque point au cap vers le centre des points voisins (moins de 50 m). Pour
  `signalisation_verticale.geojson`, l'angle va vers le carrefour dans 97 % des cas : il indique le **sens
  de circulation**, et la face regarde à l'opposé (angle + 180°). Les deux conventions peuvent aussi être
  choisies à la main.
- **Écart avec la face** : c'est l'angle entre l'axe perpendiculaire à la face et la direction
  panneau → photo (0° = pile en face, 90° = de profil, 180° = de dos). Une photo est retenue « de face »
  si cet écart ne dépasse pas l'écart maximal (45° par défaut).
- **Classement** : les vues de face viennent d'abord, de la plus récente à la plus ancienne. Pour un même
  jour (un même passage), la plus en face passe en premier, avec une légère pénalité pour la distance
  (1° ≈ 1 m). Viennent ensuite les autres vues, de la moins de biais à la plus de biais.
- **Sans vue de face** : la vue la moins de biais est affichée, avec un avertissement.

L'écart avec la face est affiché pour chaque vue et exporté dans la colonne `ecart_face_deg` du CSV.

### Tag prioritaire

Les vues qui portent un tag sémantique correspondant au champ **Tag prioritaire** passent en tête de la
liste (par défaut `osm|traffic_sign=FR:M12`). Le tag peut être posé sur la photo entière ou sur une
annotation de la photo. La clé doit contenir la partie avant `=`, et la valeur la partie après. Ainsi
`FR:M12`, `FR:M12b` et `FR:AB3;FR:M12b` correspondent. La casse est ignorée.

Parmi les vues taguées, puis parmi les autres, l'ordre reste celui décrit plus haut (de face, puis la plus
récente…). Les vues taguées sont signalées par une étiquette « tag prioritaire » et par la colonne
`tag_prioritaire` du CSV. Laisser le champ vide désactive cette priorité.

## Format d'entrée

GeoJSON en WGS84 (EPSG:4326), géométries `Point` ou `MultiPoint`. Les autres géométries sont ignorées.
