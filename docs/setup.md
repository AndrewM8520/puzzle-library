# Setting it up on TrueNAS

You need to be on the home network. Swap `POOL` for your pool's name everywhere.

**1. Get the code and make a folder for the library.** In System > Shell:

```sh
sudo mkdir -p /mnt/POOL/puzzle-library/data
sudo git clone https://github.com/AndrewM8520/puzzle-library.git /mnt/POOL/puzzle-library/app
sudo chown -R 568:568 /mnt/POOL/puzzle-library/data
```

568 is TrueNAS's built-in `apps` user, which the app runs as. It can write to `data` and
only read the code.

**2. Bring a library with you, if you have one.** Copy everything from its `data` folder
(`library.db` and the `images` folder) into `/mnt/POOL/puzzle-library/data` before the app
first starts, then run the `chown` line again.

**3. Install it.** Apps > Discover Apps > three dots > Install via YAML. Name it
`puzzle-library`, paste in [compose.yaml](../compose.yaml) and change `POOL` in both paths.

**4. Add a Claude key, if you want boxes read for you.** In the
[Claude Console](https://platform.claude.com), add some credit and create a key. Put it
between the quotes after `ANTHROPIC_API_KEY` in the YAML on the NAS. Leave auto-reload off, so
it can never spend more than the credit you put on. It can be added later by editing the app.

**5. Open it** at `http://<nas-ip>:8086` and add a puzzle to check that it saves. If it
doesn't start, look at the app's logs. The usual cause is the `chown` in step 1.

**6. Put it on the home screen.** Give the NAS a fixed address in the router first, so the
link keeps working. On an iPhone or iPad, open it in Safari > Share > Add to Home Screen.

## Photo dates on an iPhone

The date comes from the photo. If it says the photo didn't have one, tap Options at the
top or bottom of the photo picker and choose Current as the format, so the photo is sent as
it was taken.

## Updating

```sh
sudo git -C /mnt/POOL/puzzle-library/app pull
```

Then stop and start the app. The library isn't touched. If `compose.yaml` changed, paste the
new one into the app's settings too, with your key.

## Backups

Everything is in `data/`. Snapshots of its dataset are enough. The app also keeps a copy of
the database for each of the last 14 days in `data/backups`, but not of the pictures.

## Using it away from home

It has no login, so don't put it straight on the internet. With
[Tailscale](https://tailscale.com) on the NAS and on the phone, it works from anywhere and
stays private. Use the NAS's Tailscale address for the home screen link, because that one
works at home and away.

The app only answers to IP addresses and names like `nas.local` or `nas.your-tailnet.ts.net`.
For any other name, add it to the YAML as `ALLOWED_HOSTS`.
