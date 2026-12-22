# Terminal

**Browser OMP** is the default. It runs the OMP terminal with the local K2
Horizon Q4 model, without starting Linux.

1. Open **Terminal** in a secure, cross-origin isolated desktop browser
   with WebAssembly Memory64, service workers, and local folder access.
2. Choose **Open project folder** and grant read access.
3. Select **Prepare K2 Q4** while online. Wait for the runtime and model
   to be saved before disconnecting from the app server.
4. Read the notice and check the box to enable **Start OMP**.
5. Start OMP, then type in the terminal. **Shift + Esc** moves focus out of
   the terminal.

OMP can read and edit a temporary copy of your project, follow files such
as `AGENTS.md`, and run commands. Those commands can access the network
and services on this app’s origin when online. The shell does not provide
full Bash or a Linux environment. Only open folders you trust. **Stop
OMP** discards the session and its copy. Your original folder is never
changed.

## Use a Linux shell

Select **Linux** in Terminal. Install the Linux package if prompted,
then select **Start Linux**. The shell does not require a model. To use
OMP from the shell instead, prepare K2 Q4 under **Optional OMP model**
and type `omp`. If you opened a project folder, the guest gets a copy of
eligible files; shell changes are not written back to your computer.
