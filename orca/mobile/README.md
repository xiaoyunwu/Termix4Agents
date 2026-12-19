# Termix4Agents for iPhone and iPad

The mobile app lives in [Termix4Agents4Mobile on the orca branch](https://github.com/xiaoyunwu/Termix4Agents4Mobile/tree/orca). From the desktop repository, clone the companion checkout and run its tmux protocol check against a disposable local server.

```sh
./orca/mobile/prepare ../Termix4Agents4Mobile
node --import tsx orca/mobile/test-tmux.mts
```

For a different checkout location, pass its path as the last argument to the test. See [mobile build and device checks](https://github.com/xiaoyunwu/Termix4Agents4Mobile/blob/orca/Termix4Agents.md) for Xcode instructions.
