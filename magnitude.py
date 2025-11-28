import os
import datetime as dt

import pandas as pd
import streamlit as st
import matplotlib.pyplot as plt
import matplotlib.dates as mdates
import requests

# Base URL for the Vercel API. Set EARTHQUAKE_API_BASE to your deployed host (e.g., https://yourapp.vercel.app).
API_BASE = os.getenv("EARTHQUAKE_API_BASE", "http://localhost:3000")
DEFAULT_LOOKBACK_HOURS = 48


def load_earthquake_data():
    """
    Pull canonical V1 events from the Vercel API (Supabase-backed).
    Falls back to empty DataFrame on error.
    """
    end = dt.datetime.now(tz=dt.timezone.utc)
    start = end - dt.timedelta(hours=DEFAULT_LOOKBACK_HOURS)
    params = {
        "format": "geojson",
        "limit": 2000,
        "start": start.isoformat(),
        "end": end.isoformat(),
    }
    url = f"{API_BASE.rstrip('/')}/api/earthquakes"
    try:
        resp = requests.get(url, params=params, timeout=20)
        resp.raise_for_status()
        data = resp.json()
    except Exception as e:
        st.error(f"Failed to load data from API: {e}")
        return pd.DataFrame()

    features = data.get("features", [])
    rows = []
    for f in features:
        props = f.get("properties", {}) or {}
        geom = f.get("geometry", {}) or {}
        coords = geom.get("coordinates") or [None, None, None]
        lon, lat, depth = (coords + [None, None, None])[:3]
        rows.append(
            {
                "time": pd.to_datetime(props.get("time_utc")),
                "mag": props.get("best_mag"),
                "mag_type": props.get("best_mag_type"),
                "depth": depth,
                "latitude": lat,
                "longitude": lon,
                "place": props.get("place"),
            }
        )

    df = pd.DataFrame(rows)
    df = df.dropna(subset=["time", "mag", "depth"])
    df = df.sort_values("time")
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
    st.title("GUIEP Earthquake Data Explorer")
    st.write("Using canonical V1 events from Supabase via the Vercel API.")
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
