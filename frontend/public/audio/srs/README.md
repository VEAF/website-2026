# Sons du client SRS

Ces trois fichiers viennent du client DCS-SimpleRadio Standalone 2.4.1.0, dossier `DCS-SR-Client/AudioEffects` :

- `RADIO_TRANS_START.wav` : clic de début d'émission (26 ms) ;
- `RADIO_TRANS_END.wav` : clic de fin d'émission (26 ms) ;
- `NATO_TONE.wav` : tonalité que SRS mêle aux réceptions FM (2,5 s, jouée en boucle).

Source : https://github.com/ciribob/DCS-SimpleRadioStandalone, commit `d71501cd7a2f55b3988f0d0ee89ae7c8be84ef9d`, fichiers copiés tels quels (WAV 48 kHz, 16 bits, mono).

Licence : GPL-3.0, celle de SRS ; le texte est dans `LICENSE` à côté.
Ils restent sous cette licence, distincte de celle du site (MIT pour le code, CC BY 4.0 pour le contenu) : le site les sert à côté de son code, sans les modifier.

La radio en direct de la page Radio les joue quand l'interrupteur « Effets radio » est allumé (`src/utils/liveRadioAudio.ts`).
