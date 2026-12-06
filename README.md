# Saraiki Dictionary

A dataset and a web viewer for a Saraiki–English dictionary of about 12,000 entries. Each entry has a Saraiki-script headword, a roman spelling, a part of speech, an English definition and a page reference.

## Data format

The JSON file is one array. Each entry is an object with these fields:

| Field | Type | Meaning |
|---|---|---|
| `page` | number | Page of the printed source |
| `saraiki` | string or null | Headword in Shahmukhi script |
| `roman` | string or null | Headword in roman spelling |
| `pos` | string or null | Part of speech |
| `definition` | string | English definition |
| `related` | boolean | `true` if the entry belongs to the nearest headword above it |

## Source

Andrew Jukes, *Dictionary of the Jatki or Western Panjábi Language* (Lahore: Religious Book and Tract Society, 1900).
