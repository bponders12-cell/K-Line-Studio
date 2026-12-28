using System;
using System.IO.Ports;
using System.Linq;
using System.Windows;
using System.Windows.Media;
using System.Windows.Threading;
using KLineStudio.Windows.Hardware;
using KLineStudio.Windows.Protocol;

namespace KLineStudio.Windows
{
    public partial class MainWindow : Window
    {
        private readonly KLineSerialTransport _transport = new(isHondaAccord2007: true);
        private readonly DispatcherTimer _uiRefreshTimer;

        public MainWindow()
        {
            InitializeComponent();
            PortSelector.ItemsSource = SerialPort.GetPortNames();
            if (PortSelector.Items.Count > 0) PortSelector.SelectedIndex = 0;

            _transport.ConnectionStateChanged += state =>
                Dispatcher.Invoke(() => StatusText.Text = state);

            // 12.5 FPS UI refresh (80 ms interval) decouples WPF rendering from 100+ fps serial reads
            _uiRefreshTimer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(80) };
            _uiRefreshTimer.Tick += (_, _) => RefreshFrameGrid();
            _uiRefreshTimer.Start();
        }

        private void RefreshFrameGrid()
        {
            var items = _transport.FrameBuffer.SnapshotLatestFirst().Select(f => new
            {
                LogLine = f.ToFormattedLog(),
                StatusBrush = f.Status switch
                {
                    FrameStatus.Valid => Brushes.MediumSeaGreen,
                    FrameStatus.Timeout => Brushes.Goldenrod,
                    _ => Brushes.IndianRed
                }
            }).ToList();

            FrameList.ItemsSource = items;
        }

        /// <summary>
        /// Minimal Read-Only Working Example:
        /// 1. 5-baud 0x33 init at 10.4 kbps (verify 0x55 -> ~KW2 -> 0xCC)
        /// 2. Send allowlisted SAE J1979 Mode 01 PID 0x0C (Engine RPM)
        /// 3. Display decoded ECU response
        /// </summary>
        private async void OnRunMinimalExampleClick(object sender, RoutedEventArgs e)
        {
            if (PortSelector.SelectedItem is not string portName) return;
            bool ok = await _transport.ConnectAndFiveBaudInitAsync(portName, KLineConstants.DefaultBaudRate);
            if (ok)
            {
                await _transport.SendCommandAsync(new byte[] { KLineConstants.SidObdCurrentData, 0x0C });
            }
        }

        private async void OnPollHondaTable17Click(object sender, RoutedEventArgs e)
        {
            await _transport.SendHondaPcmTableRequestAsync(0x17);
        }

        protected override void OnClosed(EventArgs e)
        {
            _uiRefreshTimer.Stop();
            _transport.Dispose();
            base.OnClosed(e);
        }
    }
}
