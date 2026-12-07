#!/usr/bin/env python3
"""Write the website's screenshots: small WebP files and a compact manifest the build reads.

The 2x PNGs in docs/assets/screenshots stay the source (24 MB for 42 files). The home page shows a handful of them, so
this tool picks those, crops the tall ones to the top 16:10 of the page, scales them to 1600 px wide, and writes
site/static/assets/shots/<name>-<theme>.webp plus site/static/assets/shots/manifest.json. Run it again after
`pnpm screenshots`, or after changing SHOTS below, and commit the result. Needs Pillow with WebP support.

Usage: python3 site/tools/optimize-screenshots.py [--quality 80] [--width 1600]
"""
import argparse
import json
import os
import sys

from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(HERE, '..', '..', 'docs', 'assets', 'screenshots')
OUT = os.path.join(HERE, '..', 'static', 'assets', 'shots')

# The shots that tell the story, in the order of the tab strip. `crop` (a y offset in source pixels) keeps one 16:10
# window of a tall full-page capture, so the part that matters is shown at a readable size.
# `alt` describes what is on the screen; `title` is the tab label; `caption` is one honest line under the frame.
SHOTS = [
    {
        'name': '01-all-apps',
        'title': 'All apps',
        'caption': 'Every app of the workspace with its platforms, version and the one thing to do next.',
        'alt': 'The portfolio page listing every demo app with its platforms, version and status chips.',
    },
    {
        'name': '03-release-prepare',
        'title': 'Release',
        'caption': 'A release walked step by step: build, notes, assets, review, confirm.',
        'alt': 'The Prepare release stepper (Build, Notes, Assets, Review, Confirm) open on the Assets step.',
    },
    {
        'name': '04-store-listing',
        'title': 'Listing',
        'caption': 'Listing texts per locale, with the fields that are filled or have staged changes.',
        'alt': 'The store listing text tab with a table of locales and which fields are filled or have staged changes.',
    },
    {
        'name': '07-pending-cart',
        'title': 'Pending changes',
        'caption': 'Every staged change in one cart, with its diff, before anything is published.',
        'alt': 'The pending changes cart: staged store listing texts shown as inline diffs, with nothing selected to publish yet.',
    },
    {
        'name': '08-reviews-inbox',
        'title': 'Reviews',
        'caption': 'Reviews from both stores in one inbox, with opt-in summaries and gated replies.',
        'alt': 'The reviews inbox filtered to one app, with a review open on the right.',
    },
    {
        'name': '14-lifecycle-watches',
        'title': 'Lifecycle',
        'caption': 'Vitals on one axis, each change marked, and a reading of what moved after it.',
        'alt': 'The Lifecycle page: a chart of visits, installs, crashes and tracker events with a release marked, and a panel that reads the numbers after it.',
    },
    {
        'name': '16-lifecycle-outside',
        'title': 'Outside events',
        'caption': 'Blog posts, social posts and website commits on lanes of their own, labelled as outside Kiln.',
        'alt': 'The Lifecycle chart with visits, installs, uninstalls and crash lines, a lane of releases, and one lane each for outside blog, social and website events.',
        'crop': 1080,
    },
    {
        'name': '15-sources',
        'title': 'Sources',
        'caption': 'Outside sources and number lines are added in settings: a website, a feed, a webhook, a CSV.',
        'alt': 'The custom sources settings page listing a blog feed and a social posts source, each with its status and what it reads.',
        'crop': 0,
    },
]


def encode(img, path, quality):
    img.save(path, 'WEBP', quality=quality, method=6)
    return os.path.getsize(path)


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument('--quality', type=int, default=80)
    ap.add_argument('--width', type=int, default=1600)
    args = ap.parse_args()

    manifest_path = os.path.join(SRC, 'manifest.json')
    try:
        with open(manifest_path, encoding='utf8') as f:
            source = {(s['name'], s['theme']): s for s in json.load(f)['shots']}
    except OSError as e:
        sys.exit(f'cannot read {manifest_path}: {e}')

    os.makedirs(OUT, exist_ok=True)
    for old in os.listdir(OUT):  # never leave a file the manifest no longer names
        if old.endswith('.webp') or old == 'manifest.json':
            os.remove(os.path.join(OUT, old))

    shots = []
    total = 0
    for s in SHOTS:
        for theme in ('light', 'dark'):
            src = source.get((s['name'], theme))
            if not src:
                sys.exit(f"{s['name']} ({theme}) is not in {manifest_path}")
            img = Image.open(os.path.join(SRC, src['file'])).convert('RGB')
            if 'crop' in s:
                top = s['crop']
                img = img.crop((0, top, img.width, top + round(img.width * 10 / 16)))
            height = round(img.height * args.width / img.width)
            img = img.resize((args.width, height), Image.LANCZOS)
            file = f"{s['name']}-{theme}.webp"
            size = encode(img, os.path.join(OUT, file), args.quality)
            total += size
            shots.append({
                'name': s['name'], 'title': s['title'], 'caption': s['caption'], 'theme': theme,
                'file': file, 'width': img.width, 'height': img.height, 'alt': s['alt'],
            })
            print(f'{file:42s} {img.width}x{img.height}  {size / 1024:6.1f} KiB')
    with open(os.path.join(OUT, 'manifest.json'), 'w', encoding='utf8') as f:
        json.dump({'version': 2, 'shots': shots}, f, indent=1, ensure_ascii=False)
        f.write('\n')
    print(f'{len(shots)} files, {total / 1024:.0f} KiB in total')


if __name__ == '__main__':
    main()
