import pandas as pd
import streamlit as st
import matplotlib.pyplot as plt
import matplotlib.dates as mdates

USGS_CSV_URL = "https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/all_day.csv"

def load_earthquake_data(url=USGS_CSV_URL):
    try:
        df = pd.read_csv(url)
    except Exception as e:
        st.error(f"Failed to load data: {e}")
        return pd.DataFrame()
    # Parse time column
    df['time'] = pd.to_datetime(df['time'], errors='coerce')
    df = df.dropna(subset=['time', 'mag', 'depth'])
    df = df.sort_values('time')
    return df

def plot_mag_over_time(df):
    fig, ax = plt.subplots(figsize=(12, 5))
    ax.vlines(df['time'], 0, df['mag'], color='steelblue', linewidth=2)
    for i, row in df.iterrows():
        ax.text(row['time'], row['mag'] + 0.05, f"{row['mag']:.1f}", ha='center', va='bottom', fontsize=8)
    ax.xaxis.set_major_locator(mdates.AutoDateLocator())
    ax.xaxis.set_major_formatter(mdates.DateFormatter('%b %d, %Y %H:%M'))
    plt.xticks(rotation=45, ha='right', fontsize=9)
    plt.title('Time vs Magnitude')
    plt.xlabel('Time')
    plt.ylabel('Magnitude')
    plt.grid(axis='y', linestyle='--', alpha=0.6)
    plt.tight_layout()
    st.pyplot(fig)

def plot_depth_over_time(df):
    fig, ax = plt.subplots(figsize=(12, 5))
    ax.vlines(df['time'], 0, df['depth'], color='darkorange', linewidth=2)
    for i, row in df.iterrows():
        ax.text(row['time'], row['depth'] + 0.2, f"{row['depth']:.1f}", ha='center', va='bottom', fontsize=8)
    ax.xaxis.set_major_locator(mdates.AutoDateLocator())
    ax.xaxis.set_major_formatter(mdates.DateFormatter('%b %d, %Y %H:%M'))
    plt.xticks(rotation=45, ha='right', fontsize=9)
    plt.title('Time vs Depth')
    plt.xlabel('Time')
    plt.ylabel('Depth (km)')
    plt.grid(axis='y', linestyle='--', alpha=0.6)
    plt.tight_layout()
    st.pyplot(fig)

def main():
    st.title("USGS Earthquake Data Explorer")
    st.write("Automatically updated with the latest data from the USGS.")
    df = load_earthquake_data()
    if df.empty:
        st.stop()
    # Sidebar filters
    st.sidebar.header("Filters")
    min_mag = st.sidebar.slider("Minimum Magnitude", float(df['mag'].min()), float(df['mag'].max()), 2.5, 0.1)
    # Extract country/region from 'place' column
    def extract_region(place):
        if pd.isna(place):
            return 'Unknown'
        region = place.split(',')[-1].strip()
        # Remove trailing 'region' or similar suffixes
        region = region.replace(' region', '').replace(' Region', '')
        return region
    df['region'] = df['place'].apply(extract_region)
    region_options = ['All'] + sorted(df['region'].dropna().unique())
    region = st.sidebar.selectbox("Region or Country", region_options)
    # Apply filters
    filtered_df = df[df['mag'] >= min_mag]
    if region != 'All':
        filtered_df = filtered_df[filtered_df['region'] == region]
    chart_type = st.sidebar.radio(
        "Select graph type:",
        ("Magnitude over Time", "Depth over Time")
    )
    if filtered_df.empty:
        st.warning("No data matches your filters.")
        st.stop()
    if chart_type == "Magnitude over Time":
        plot_mag_over_time(filtered_df)
    else:
        plot_depth_over_time(filtered_df)

if __name__ == "__main__":
    main()
